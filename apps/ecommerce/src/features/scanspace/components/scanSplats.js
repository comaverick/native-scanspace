/**
 * Furniture drawn as Gaussian splats: soft coloured specks fitted to the scan's photos. They hold what triangles
 * cannot (a fan's grille, mesh cloth, clear boxes). Walls, floor and ceiling stay the scan's own surface.
 */
import * as THREE from 'three';

const WIDTH = 2048;
/** Bytes a splat in a .splats file: place 3 x float32, colour and opacity 4 x uint8, spread (cm2) 6 x float16, sheen 9 x int8, photos that
 * saw it, share of photos that saw through it, how far its colour is from theirs: int8 each, of 127 (-1: not counted). */
const STRIDE = 40;
/** The file's sheen (first-order spherical harmonics) runs from -SHEEN to SHEEN. */
const SHEEN = 1;
/** A piece is drawn by its splats when at least this many photos saw it, and no more than this share of the room sees it badly. */
export const SPLAT_MIN_PHOTOS = 6;
export const SPLAT_MAX_UNSEEN = 0.35;

/** A .splats file: { n, places (xyz), words (10 x uint32 a splat), colours (rgb + opacity), seen }. */
export function readSplats(buffer) {
  const n = Math.floor(buffer.byteLength / STRIDE);
  const words = new Uint32Array(buffer, 0, n * 10);
  const floats = new Float32Array(buffer, 0, n * 10);
  const bytes = new Uint8Array(buffer, 0, n * STRIDE);
  const places = new Float32Array(n * 3);
  const colours = new Uint8Array(n * 4);
  const seen = new Int8Array(n);
  const through = new Int8Array(n);
  const off = new Int8Array(n);
  for (let i = 0; i < n; i++) {
    places.set(floats.subarray(i * 10, i * 10 + 3), i * 3);
    colours.set(bytes.subarray(i * STRIDE + 12, i * STRIDE + 16), i * 4);
    seen[i] = bytes[i * STRIDE + 37] << 24 >> 24;
    through[i] = bytes[i * STRIDE + 38] << 24 >> 24;
    off[i] = bytes[i * STRIDE + 39] << 24 >> 24;
  }
  return { n, places, words, colours, seen, through, off };
}

/** How many photos saw each piece (the middle of its splats' counts), by piece number. */
export function photosPerPiece(splats, owners, count) {
  const lists = Array.from({ length: count }, () => []);
  for (let i = 0; i < splats.n; i++) if (owners[i] && splats.seen[i] >= 0) lists[owners[i] - 1].push(splats.seen[i]);
  return lists.map(l => (l.length ? l.sort((a, b) => a - b)[l.length >> 1] : 0));
}

/**
 * Whether each piece's splats found its shape, by piece number. Where the photos disagree (few of them, or a thing moved
 * while it was scanned) many see straight through the splats and the colours match no photo: those show as smears. A
 * shelf or a fan is seen through as well, but its colours are right.
 */
const THROUGH = 0.15;
const OFF = 0.14;
export function splatsHold(splats, owners, count) {
  const sums = Array.from({ length: count }, () => [0, 0, 0, 0]);
  for (let i = 0; i < splats.n; i++) {
    if (!owners[i] || splats.colours[i * 4 + 3] < 77) continue;
    const s = sums[owners[i] - 1];
    if (splats.through[i] >= 0) { s[0] += splats.through[i] / 127; s[1]++; }
    if (splats.off[i] >= 0) { s[2] += splats.off[i] / 127; s[3]++; }
  }
  return sums.map(([through, n, off, m]) => {
    const piece = { through: n ? through / n : 0, off: m ? off / m : 0 };
    return { ...piece, holds: piece.through < THROUGH || piece.off < OFF };
  });
}

/** Photos taken within this angle (cosine) of where one stands show a piece as one sees it. */
const SAME_SIDE = Math.cos(40 * Math.PI / 180);

/**
 * Splats look right only from about where photos were taken: from any other side they fall apart into smears. This tells
 * how well the photos cover each piece (by its number) from a spot: 0 not at all, 1 fully. `views`: views.json of
 * pack_splats.py, which photos saw each cube of the room and where they were taken from.
 */
export function createSplatViews(views, splats, owners, count) {
  const size = views.cube;
  const P = splats.places;
  const cubes = Array.from({ length: count }, () => new Map());
  for (let i = 0; i < splats.n; i++) {
    if (!owners[i] || splats.colours[i * 4 + 3] < 64) continue;
    const key = `${Math.floor(P[i * 3] / size)},${Math.floor(P[i * 3 + 1] / size)},${Math.floor(P[i * 3 + 2] / size)}`;
    cubes[owners[i] - 1].set(key, (cubes[owners[i] - 1].get(key) || 0) + 1);
  }
  // per cube: how much of the piece is in it, its middle, and the directions it was photographed from
  const pieces = cubes.map(m => [...m].map(([key, share]) => {
    const middle = key.split(',').map(v => (Number(v) + 0.5) * size);
    const from = (views.saw[key] || []).map(e => {
      const d = views.eyes[e].map((v, k) => v - middle[k]);
      const l = Math.hypot(...d) || 1;
      return d.map(v => v / l);
    });
    return { share, middle, from };
  }));
  return {
    /** `eye`: where one stands, turned and shifted with the piece back to where it was scanned */
    covered(n, eye) {
      let all = 0;
      let good = 0;
      for (const { share, middle, from } of pieces[n]) {
        const [x, y, z] = [eye.x - middle[0], eye.y - middle[1], eye.z - middle[2]];
        const least = SAME_SIDE * Math.hypot(x, y, z);
        let photos = 0;
        for (let k = 0; k < from.length && photos < 2; k++) if (from[k][0] * x + from[k][1] * y + from[k][2] * z > least) photos++;
        all += share;
        good += share * photos / 2;
      }
      return all ? good / all : 0;
    }
  };
}

/**
 * From how much of the room (0 to 1) each piece is badly covered by photos, for someone standing there: a piece smeared
 * from a good part of the room is better off as its solid model. `views`: from createSplatViews.
 */
const BADLY_COVERED = 0.62;
export function splatsUnseen(views, count, polygon) {
  const inside = (x, z) => polygon.reduce((is, a, i) => {
    const b = polygon[(i || polygon.length) - 1];
    return (a.z > z) !== (b.z > z) && x < (b.x - a.x) * (z - a.z) / (b.z - a.z) + a.x ? !is : is;
  }, false);
  const [xs, zs] = [polygon.map(p => p.x), polygon.map(p => p.z)];
  const spots = [];
  for (let x = Math.min(...xs); x < Math.max(...xs); x += 0.3) {
    for (let z = Math.min(...zs); z < Math.max(...zs); z += 0.3) if (inside(x, z)) spots.push({ x, y: 1.6, z });
  }
  return Array.from({ length: count }, (_, n) => spots.filter(eye => views.covered(n, eye) < BADLY_COVERED).length / (spots.length || 1));
}

/**
 * Specks of the old floor under and round the pieces: within FLOOR_BAND of the floor and coloured like the floor splats
 * nearby (half-metre squares). They would lie on a new floor, so they go back to the room.
 */
const FLOOR_BAND = 0.09;
function dropFloorSpecks(splats, owners, ground) {
  const P = splats.places;
  const C = splats.colours;
  const tone = i => { const s = C[i * 4] + C[i * 4 + 1] + C[i * 4 + 2] + 1; return [C[i * 4] / s, C[i * 4 + 2] / s, s]; };
  const squares = new Map();
  const at = (x, z) => `${Math.floor(x * 2)},${Math.floor(z * 2)}`;
  for (let i = 0; i < splats.n; i++) {
    const y = P[i * 3 + 1] - ground(P[i * 3], P[i * 3 + 2]);
    if (owners[i] || C[i * 4 + 3] < 128 || Math.abs(y) > 0.03) continue;
    const key = at(P[i * 3], P[i * 3 + 2]);
    if (!squares.has(key)) squares.set(key, []);
    squares.get(key).push(tone(i));
  }
  const middle = (l, k) => l.map(t => t[k]).sort((a, b) => a - b)[l.length >> 1];
  const floor = new Map([...squares].filter(([, l]) => l.length > 20).map(([key, l]) => [key, [0, 1, 2].map(k => middle(l, k))]));
  if (!floor.size) return;
  const whole = [0, 1, 2].map(k => middle([...floor.values()], k));
  for (let i = 0; i < splats.n; i++) {
    if (!owners[i]) continue;
    const y = P[i * 3 + 1] - ground(P[i * 3], P[i * 3 + 2]);
    if (y > FLOOR_BAND) continue;
    const f = floor.get(at(P[i * 3], P[i * 3 + 2])) || whole;
    const t = tone(i);
    // the closer to the floor, the less alike it has to be
    const near = 1 - Math.max(0, y) / FLOOR_BAND;
    if (Math.abs(t[0] - f[0]) + Math.abs(t[1] - f[1]) < 0.04 + 0.06 * near && t[2] > f[2] * (0.6 - 0.25 * near)) owners[i] = 0;
  }
}

/** The wall nearest to a place: how far it is (m), its number, and how far along it. */
function nearestWall(polygon, x, z) {
  const best = { far: Infinity, wall: 0, along: 0 };
  for (let k = 0; k < polygon.length; k++) {
    const p = polygon[k];
    const q = polygon[(k + 1) % polygon.length];
    const [ex, ez] = [q.x - p.x, q.z - p.z];
    const u = Math.max(0, Math.min(1, ((x - p.x) * ex + (z - p.z) * ez) / (ex * ex + ez * ez || 1)));
    const far = Math.hypot(x - p.x - u * ex, z - p.z - u * ez);
    if (far < best.far) { best.far = far; best.wall = k; best.along = u * Math.hypot(ex, ez); }
  }
  return best;
}

/**
 * Bits of the wall that came along with the pieces in front of it (they hang behind a moved piece as grey wisps): close to
 * the wall and coloured like the wall splats round there (WALL_SQUARE squares). They go back to the room, whose own wall or
 * its fill shows there. So do lone specks off a piece's scanned surface with hardly anything of the piece round them.
 * Further out than WALL_BAND a thing may well be wall coloured (a screen, a white board): it stays. Distances are from
 * the room's outline, also where the wall itself stands further in (0938's doors): measured from there, things hanging on
 * it lost parts of their own (tan trousers before a cream door). `owners` (changed in place), `loose`: from splatOwners.
 */
const WALL_FLAT = 0.06;      // on the wall itself and off the piece: the wall, whatever its colour
const WALL_SKIN = 0.1;
const WALL_BAND = 0.18;
const WALL_SQUARE = 0.25;
const LONE_CUBE = 0.05;
const LONE = 20;
export function dropWallBits(splats, owners, loose, polygon) {
  const P = splats.places;
  const C = splats.colours;
  const at = (wall, a, b) => `${wall},${a},${b}`;
  const square = v => Math.floor(v / WALL_SQUARE);
  const lists = new Map();
  const bits = [];
  for (let i = 0; i < splats.n; i++) {
    const { far, wall, along } = nearestWall(polygon, P[i * 3], P[i * 3 + 2]);
    if (owners[i]) {
      if (far < WALL_FLAT && loose[i] > 1) owners[i] = 0;
      else if (far < WALL_SKIN || (far < WALL_BAND && loose[i])) bits.push([i, far, wall, square(along), square(P[i * 3 + 1])]);
    } else if (far < 0.06 && C[i * 4 + 3] >= 150) {
      const key = at(wall, square(along), square(P[i * 3 + 1]));
      if (!lists.has(key)) lists.set(key, []);
      lists.get(key).push(i);
    }
  }
  const middle = (l, k) => l.map(i => C[i * 4 + k]).sort((a, b) => a - b)[l.length >> 1];
  const tone = (r, g, b) => { const s = r + g + b + 3; return [(r + 1) / s, (b + 1) / s, Math.log(s)]; };
  const walls = new Map([...lists].filter(([, l]) => l.length >= 15).map(([key, l]) => [key, tone(middle(l, 0), middle(l, 1), middle(l, 2))]));
  // the wall's colours round a square: its own and its neighbours', further off where the piece hides the wall
  const round = new Map();
  const wallTones = (wall, a, b) => {
    const key = at(wall, a, b);
    if (round.has(key)) return round.get(key);
    const found = [];
    for (let r = 0; r <= 6 && found.length < 4; r++) {
      for (let i = -r; i <= r; i++) {
        for (let j = -r; j <= r; j++) {
          const t = Math.max(Math.abs(i), Math.abs(j)) === r && walls.get(at(wall, a + i, b + j));
          if (t) found.push(t);
        }
      }
    }
    round.set(key, found);
    return found;
  };
  for (const [i, far, wall, a, b] of bits) {
    const t = tone(C[i * 4], C[i * 4 + 1], C[i * 4 + 2]);
    const light = far < WALL_SKIN ? 0.35 : 0.25;
    if (wallTones(wall, a, b).some(w => Math.abs(t[0] - w[0]) + Math.abs(t[1] - w[1]) < 0.03 && Math.abs(t[2] - w[2]) < light)) owners[i] = 0;
  }
  // lone specks: how much of the piece is in the 15 cm round each
  const cube = v => Math.floor(v / LONE_CUBE) + 500;
  const place = (n, x, y, z) => ((n * 1000 + x) * 1000 + y) * 1000 + z;
  const much = new Map();
  for (let i = 0; i < splats.n; i++) {
    if (!owners[i]) continue;
    const key = place(owners[i], cube(P[i * 3]), cube(P[i * 3 + 1]), cube(P[i * 3 + 2]));
    much.set(key, (much.get(key) || 0) + C[i * 4 + 3] / 255);
  }
  for (let i = 0; i < splats.n; i++) {
    if (!owners[i] || loose[i] < 2) continue;
    const [x, y, z] = [cube(P[i * 3]), cube(P[i * 3 + 1]), cube(P[i * 3 + 2])];
    let round15 = 0;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) round15 += much.get(place(owners[i], x + a, y + b, z + c)) || 0;
    if (round15 < LONE) owners[i] = 0;
  }
}

const CELL = 0.025;
/** A splat this far (m) from every scanned surface belongs to the nearest piece still (a fan's grille is hardly scanned). */
const REACH = 0.25;

/** Which surface lies nearest to each cell of the room, and how far (cells): one spreading pass out from the samples. */
function nearestSurface(chunks, owners, box, scraps) {
  const size = [0, 1, 2].map(k => Math.ceil((box.max[k] - box.min[k]) / CELL) + 1);
  const at = (x, y, z) => {
    const [i, j, k] = [Math.floor((x - box.min[0]) / CELL), Math.floor((y - box.min[1]) / CELL), Math.floor((z - box.min[2]) / CELL)];
    return i < 0 || j < 0 || k < 0 || i >= size[0] || j >= size[1] || k >= size[2] ? -1 : (k * size[1] + j) * size[0] + i;
  };
  const count = size[0] * size[1] * size[2];
  const spread = wanted => {
    const who = new Uint8Array(count);
    const far = new Uint8Array(count).fill(255);
    let front = [];
    chunks.forEach((chunk, ci) => {
      const P = chunk.positions;
      const I = chunk.indices;
      for (let t = 0; t < I.length / 3; t++) {
        const owner = owners[ci][t];
        if (wanted ? !owner : owner || scraps?.[ci]?.[t]) continue;
        const [a, b, c] = [I[t * 3] * 3, I[t * 3 + 1] * 3, I[t * 3 + 2] * 3];
        const long = Math.max(Math.hypot(P[a] - P[b], P[a + 1] - P[b + 1], P[a + 2] - P[b + 2]), Math.hypot(P[a] - P[c], P[a + 1] - P[c + 1], P[a + 2] - P[c + 2]));
        const steps = Math.min(40, Math.max(1, Math.ceil(long / 0.02)));
        for (let i = 0; i < steps; i++) {
          for (let j = 0; j < steps - i; j++) {
            const u = (i + 1 / 3) / steps;
            const v = (j + 1 / 3) / steps;
            const cell = at(P[a] + (P[b] - P[a]) * u + (P[c] - P[a]) * v, P[a + 1] + (P[b + 1] - P[a + 1]) * u + (P[c + 1] - P[a + 1]) * v, P[a + 2] + (P[b + 2] - P[a + 2]) * u + (P[c + 2] - P[a + 2]) * v);
            if (cell < 0 || far[cell] === 0) continue;
            far[cell] = 0;
            who[cell] = owner;
            front.push(cell);
          }
        }
      }
    });
    const [w, h] = size;
    for (let d = 1; front.length && d <= REACH / CELL; d++) {
      const next = [];
      for (const cell of front) {
        const i = cell % w;
        const j = Math.floor(cell / w) % h;
        for (const [ok, to] of [[i > 0, cell - 1], [i < w - 1, cell + 1], [j > 0, cell - w], [j < h - 1, cell + w], [cell >= w * h, cell - w * h], [cell + w * h < count, cell + w * h]]) {
          if (!ok || far[to] <= d) continue;
          far[to] = d;
          who[to] = who[cell];
          next.push(to);
        }
      }
      front = next;
    }
    return { who, far };
  };
  return { at, pieces: spread(true), room: spread(false) };
}

/**
 * The cheapest cut between two ends (Dinic's maximum flow). `a[i]`, `b[i]`: how much node i hangs on each end;
 * `links`: [from, to, how much, ...], as much both ways. Returns 1 for the nodes that stay with end a.
 */
function cheapestCut(a, b, links) {
  const n = a.length;
  const [S, T] = [n, n + 1];
  const FINE = 1000;
  const head = new Int32Array(n + 2).fill(-1);
  const edges = (n + links.length / 3) * 2 + n * 2;
  const next = new Int32Array(edges);
  const to = new Int32Array(edges);
  const room = new Int32Array(edges);
  let m = 0;
  const link = (u, v, there, back) => {
    to[m] = v; room[m] = there; next[m] = head[u]; head[u] = m++;
    to[m] = u; room[m] = back; next[m] = head[v]; head[v] = m++;
  };
  for (let i = 0; i < n; i++) {
    link(S, i, Math.round(a[i] * FINE), 0);
    link(i, T, Math.round(b[i] * FINE), 0);
  }
  for (let k = 0; k < links.length; k += 3) link(links[k], links[k + 1], Math.round(links[k + 2] * FINE), Math.round(links[k + 2] * FINE));
  const level = new Int32Array(n + 2);
  const at = new Int32Array(n + 2);
  const queue = new Int32Array(n + 2);
  const path = [];
  const reach = () => {
    level.fill(-1);
    level[S] = 0;
    queue[0] = S;
    for (let i = 0, many = 1; i < many; i++) for (let e = head[queue[i]]; e >= 0; e = next[e]) {
      if (room[e] > 0 && level[to[e]] < 0) { level[to[e]] = level[queue[i]] + 1; queue[many++] = to[e]; }
    }
    return level[T] >= 0;
  };
  while (reach()) {
    at.set(head);
    path.length = 0;
    for (let u = S; ;) {
      if (u === T) {
        let least = Infinity;
        for (const e of path) least = Math.min(least, room[e]);
        let back = 0;
        path.forEach((e, k) => { room[e] -= least; room[e ^ 1] += least; if (!room[e] && !back) back = k + 1; });
        path.length = back - 1;
        u = path.length ? to[path[path.length - 1]] : S;
      }
      while (at[u] >= 0 && !(room[at[u]] > 0 && level[to[at[u]]] === level[u] + 1)) at[u] = next[at[u]];
      if (at[u] >= 0) { path.push(at[u]); u = to[at[u]]; continue; }
      if (u === S) break;
      level[u] = -1;
      path.pop();
      u = path.length ? to[path[path.length - 1]] : S;
    }
  }
  return Uint8Array.from(a, (_, i) => (level[i] >= 0 ? 1 : 0));
}

// Where pieces touch, the nearest scanned surface can be the neighbour's: a strip of the chair would stay with the desk, a
// cloth hanging off the rack with the shelf. So the splats of a piece are put in groups, close together and of like colour,
// and a small group goes with the piece it touches most; then two pieces that touch are parted where they hang together
// least
const TOUCH = 0.035;         // m
const TOUCHING = 10;         // the nearest splats looked at
const LIKE = 0.14;           // colours this far apart (of 1) hardly count as like
const TOGETHER = 0.35;
const OWN_HOLD = 1.5;        // its own piece counts for more: only what clearly hangs on another goes there
const BODY = 0.12;           // a group with this much of its piece is the piece itself
const SEEN = 70;             // (of 255; a fainter splat goes with the clear one beside it)
const PART_CELL = 0.04;
const PART_REACH = 3;        // (cells) only what lies this near the other piece can change hands
const PART_HOLD = 0.1;
const PART_CONTACT = 3;
function keepTogether(splats, owners, count) {
  const P = splats.places;
  const C = splats.colours;
  const grid = new Map();
  const key = (x, y, z) => ((x + 2048) * 4096 + y + 2048) * 4096 + z + 2048;
  const cellOf = (i, k) => Math.floor(P[i * 3 + k] / TOUCH);
  const clear = [];
  const faint = [];
  for (let i = 0; i < owners.length; i++) {
    if (!owners[i]) continue;
    if (C[i * 4 + 3] <= SEEN) { faint.push(i); continue; }
    const k = key(cellOf(i, 0), cellOf(i, 1), cellOf(i, 2));
    const cell = grid.get(k);
    if (cell) cell.push(clear.length); else grid.set(k, [clear.length]);
    clear.push(i);
  }
  /** Calls `take(number in clear, distance squared)` for the clear splats within reach of splat i. */
  const around = (i, take) => {
    const [x, y, z] = [cellOf(i, 0), cellOf(i, 1), cellOf(i, 2)];
    for (let a = x - 1; a <= x + 1; a++) for (let b = y - 1; b <= y + 1; b++) for (let c = z - 1; c <= z + 1; c++) {
      for (const n of grid.get(key(a, b, c)) || []) {
        const j = clear[n];
        const d = (P[i * 3] - P[j * 3]) ** 2 + (P[i * 3 + 1] - P[j * 3 + 1]) ** 2 + (P[i * 3 + 2] - P[j * 3 + 2]) ** 2;
        if (d < TOUCH * TOUCH && j !== i) take(n, d);
      }
    }
  };
  const to = new Int32Array(clear.length * TOUCHING).fill(-1);
  const how = new Float32Array(clear.length * TOUCHING);
  const root = Int32Array.from(clear, (_, n) => n);
  const find = n => { while (root[n] !== n) n = root[n] = root[root[n]]; return n; };
  const best = new Float64Array(TOUCHING);
  clear.forEach((i, n) => {
    const at = n * TOUCHING;
    let many = 0;
    around(i, (m, d) => {
      if (many === TOUCHING && d >= best[many - 1]) return;
      let s = many < TOUCHING ? many++ : many - 1;
      for (; s > 0 && best[s - 1] > d; s--) { best[s] = best[s - 1]; to[at + s] = to[at + s - 1]; }
      best[s] = d;
      to[at + s] = m;
    });
    for (let s = 0; s < many; s++) {
      const j = clear[to[at + s]];
      const off = (Math.abs(C[i * 4] - C[j * 4]) + Math.abs(C[i * 4 + 1] - C[j * 4 + 1]) + Math.abs(C[i * 4 + 2] - C[j * 4 + 2])) / 765 / LIKE;
      how[at + s] = Math.exp(-off * off) * (1 - Math.sqrt(best[s]) / TOUCH * 0.7);
      if (owners[i] === owners[j] && how[at + s] > TOGETHER) root[find(n)] = find(to[at + s]);
    }
  });
  const size = new Int32Array(clear.length);
  const total = new Int32Array(count + 1);
  const largest = new Int32Array(count + 1);
  clear.forEach((i, n) => { size[find(n)]++; total[owners[i]]++; });
  clear.forEach((i, n) => { largest[owners[i]] = Math.max(largest[owners[i]], size[n]); });
  const touches = new Map();      // small group: [[other group, how much], ...]
  const small = n => size[n] < largest[owners[clear[n]]] && size[n] <= BODY * total[owners[clear[n]]];
  const note = (a, b, much) => {
    if (!small(a)) return;
    if (!touches.has(a)) touches.set(a, new Map());
    touches.get(a).set(b, (touches.get(a).get(b) || 0) + much);
  };
  for (let n = 0; n < clear.length; n++) {
    for (let s = n * TOUCHING; s < (n + 1) * TOUCHING && to[s] >= 0; s++) {
      const [a, b] = [find(n), find(to[s])];
      if (a !== b) { note(a, b, how[s]); note(b, a, how[s]); }
    }
  }
  const now = Uint8Array.from(clear, i => owners[i]);      // of each group's first
  const pull = new Float32Array(count + 1);
  for (let round = 0; round < 12; round++) {
    const moved = [];
    for (const [a, others] of touches) {
      pull.fill(0);
      for (const [b, much] of others) pull[now[b]] += much;
      pull[owners[clear[a]]] *= OWN_HOLD;
      const most = pull.indexOf(Math.max(...pull));
      if (pull[most] > pull[now[a]] * 1.01) moved.push([a, most]);
    }
    if (!moved.length) break;
    for (const [a, piece] of moved) now[a] = piece;
  }
  const piece = Uint8Array.from(clear, (_, n) => now[find(n)]);
  partPieces(splats, clear, piece, to, how, count);
  const goes = faint.map(i => {
    let [near, goesTo] = [Infinity, owners[i]];
    around(i, (n, d) => { if (d < near && owners[clear[n]] === owners[i]) { near = d; goesTo = piece[n]; } });
    return goesTo;
  });
  faint.forEach((i, n) => { owners[i] = goes[n]; });
  clear.forEach((i, n) => { owners[i] = piece[n]; });
}

/** Parts touching pieces where they hang together least: changes `piece` (of each splat in `clear`). `to`, `how`: each
 * one's nearest neighbours and how much it hangs on them. */
function partPieces(splats, clear, piece, to, how, count) {
  if (!clear.length) return;
  const P = splats.places;
  const low = [0, 1, 2].map(k => clear.reduce((l, i) => Math.min(l, P[i * 3 + k]), Infinity) - (PART_REACH + 1) * PART_CELL);
  const [w, h, d] = [0, 1, 2].map(k => Math.ceil((clear.reduce((l, i) => Math.max(l, P[i * 3 + k]), -Infinity) - low[k]) / PART_CELL) + PART_REACH + 2);
  const cell = Int32Array.from(clear, i => Math.floor((P[i * 3] - low[0]) / PART_CELL) + w * (Math.floor((P[i * 3 + 1] - low[1]) / PART_CELL) + h * Math.floor((P[i * 3 + 2] - low[2]) / PART_CELL)));
  /** The cells within reach of a piece. */
  const nearPiece = q => {
    let mask = new Uint8Array(w * h * d);
    clear.forEach((_, n) => { if (piece[n] === q) mask[cell[n]] = 1; });
    for (const step of [1, w, w * h]) {
      const wide = mask.slice();
      for (let c = PART_REACH * step; c < mask.length - PART_REACH * step; c++) if (mask[c]) for (let k = -PART_REACH; k <= PART_REACH; k++) wide[c + k * step] = 1;
      mask = wide;
    }
    return mask;
  };
  const first = piece.slice();
  const number = new Int32Array(clear.length);
  for (let pass = 0; pass < 2; pass++) {
    const contact = new Float64Array((count + 1) * (count + 1));
    for (let n = 0; n < clear.length; n++) for (let s = n * TOUCHING; s < (n + 1) * TOUCHING && to[s] >= 0; s++) {
      const [p, q] = [piece[n], piece[to[s]]];
      if (p !== q) contact[Math.min(p, q) * (count + 1) + Math.max(p, q)] += how[s];
    }
    const pairs = Array.from(contact.keys()).filter(c => contact[c] >= PART_CONTACT).sort((p, q) => contact[q] - contact[p]);
    let moved = 0;
    for (const pair of pairs) {
      const [A, B] = [Math.floor(pair / (count + 1)), pair % (count + 1)];
      const [nearA, nearB] = [nearPiece(A), nearPiece(B)];
      number.fill(-1);
      const here = [];
      for (let n = 0; n < clear.length; n++) if ((piece[n] === A && nearB[cell[n]]) || (piece[n] === B && nearA[cell[n]])) number[n] = here.push(n) - 1;
      const a = Float64Array.from(here, n => (first[n] === A ? PART_HOLD : 0));
      const b = Float64Array.from(here, n => (first[n] === B ? PART_HOLD : 0));
      const links = [];
      for (let n = 0; n < clear.length; n++) for (let s = n * TOUCHING; s < (n + 1) * TOUCHING && to[s] >= 0; s++) {
        const [p, q] = [number[n], number[to[s]]];
        if (p >= 0 && q >= 0) links.push(p, q, how[s]);
        else if (p >= 0 || q >= 0) {
          const other = piece[p >= 0 ? to[s] : n];
          if (other === A) a[p >= 0 ? p : q] += how[s];
          else if (other === B) b[p >= 0 ? p : q] += how[s];
        }
      }
      const stays = cheapestCut(a, b, links);
      here.forEach((n, k) => {
        const goesTo = stays[k] ? A : B;
        if (piece[n] !== goesTo) { piece[n] = goesTo; moved++; }
      });
    }
    if (!moved) return;
  }
}

/**
 * `owners`: the piece each splat belongs to, its number in `ids` + 1, or 0 for the room's own surface; `loose`: how far
 * each lies from its piece's scanned surface, for dropWallBits. `triangles` maps a piece's
 * id to its [{ chunk, triangles }]; `polygon` is the room's outline, `ground(x, z)` its floor height;
 * `scraps[chunk][triangle]` marks bits of the room's mesh that are really furniture.
 */
export function splatOwners(splats, chunks, ids, triangles, polygon, ground, ceiling, scraps) {
  const owners = chunks.map(c => new Uint8Array(c.indices.length / 3));
  ids.forEach((id, n) => { for (const part of triangles.get(id) || []) for (const t of part.triangles) owners[part.chunk][t] = n + 1; });
  const xs = polygon.map(p => p.x);
  const zs = polygon.map(p => p.z);
  const near = nearestSurface(chunks, owners, { min: [Math.min(...xs) - 0.1, -0.1, Math.min(...zs) - 0.1], max: [Math.max(...xs) + 0.1, ceiling + 0.1, Math.max(...zs) + 0.1] }, scraps);
  const out = new Uint8Array(splats.n);
  const loose = new Uint8Array(splats.n);      // how far (cells) from the piece's scanned surface
  const P = splats.places;
  for (let i = 0; i < splats.n; i++) {
    const [x, y, z] = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
    const cell = near.at(x, y, z);
    if (cell < 0 || y > ceiling - 0.04 || !near.pieces.who[cell] || y < ground(x, z) + 0.012) continue;
    const own = near.pieces.far[cell];
    const room = near.room.far[cell];
    if (room < own && room <= 2) continue;
    if (own > 0 && nearestWall(polygon, x, z).far < 0.03) continue;
    out[i] = near.pieces.who[cell];
    loose[i] = own;
  }
  dropFloorSpecks(splats, out, ground);
  keepTogether(splats, out, ids.length);
  return { owners: out, loose };
}

// `read` gives a splat's: owner, place (at), colour, spread (s0 s1 s2) and sheen (h0 h1 h2), from `inputs`
const vertexShader = (pieces, inputs, read) => `
precision highp float;
precision highp int;
precision highp usampler2D;
uniform usampler2D uSplats;
uniform mat4 uPieces[${pieces}];
uniform vec2 uScreen;
uniform float uMaxY;
uniform float uFade[${pieces}];
${inputs}
out vec4 vColor;
out vec2 vAt;
uvec4 bytes(uint v) { return uvec4(v & 255u, (v >> 8) & 255u, (v >> 16) & 255u, v >> 24); }
vec4 bytes01(uint v) { return vec4(bytes(v)) / 255.0; }
vec4 bytes11(uint v) { return vec4((ivec4(bytes(v)) ^ 128) - 128) / 127.0; }
void main() {
  gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
  ${read}
  mat4 place = uPieces[owner - 1u];
  if (place[3][3] < 0.5) return;
  vec4 world = place * vec4(at, 1.0);
  if (world.y > uMaxY) return;
  vec3 eye = (viewMatrix * world).xyz;
  float depth = -eye.z;
  if (depth < 0.08) return;
  vec4 clip = projectionMatrix * vec4(eye, 1.0);
  if (abs(clip.x) > clip.w * 1.3 || abs(clip.y) > clip.w * 1.3) return;
  mat3 spread = mat3(s0.x, s0.y, s1.x, s0.y, s1.y, s2.x, s1.x, s2.x, s2.y);
  mat3 turn = mat3(viewMatrix) * mat3(place);
  spread = turn * (spread * 1e-4) * transpose(turn);
  vec2 focal = vec2(projectionMatrix[0][0], projectionMatrix[1][1]) * uScreen * 0.5;
  vec3 ju = vec3(focal.x / depth, 0.0, focal.x * eye.x / (depth * depth));
  vec3 jv = vec3(0.0, focal.y / depth, focal.y * eye.y / (depth * depth));
  float uu = dot(ju, spread * ju), vv = dot(jv, spread * jv), uv = dot(ju, spread * jv);
  float was = max(uu * vv - uv * uv, 1e-9);
  uu += 0.12; vv += 0.12;
  float thin = sqrt(was / max(uu * vv - uv * uv, 1e-9));
  float mid = 0.5 * (uu + vv), part = length(vec2(0.5 * (uu - vv), uv));
  float big = mid + part, small = max(mid - part, 0.05);
  vec2 axis = abs(uv) < 1e-6 ? (uu >= vv ? vec2(1.0, 0.0) : vec2(0.0, 1.0)) : normalize(vec2(uv, big - uu));
  // only as wide as it can be seen (down to 2 steps of 255): a faint one needs a smaller square
  vec4 rgba = colour;
  rgba.a *= thin * uFade[owner - 1u];
  if (rgba.a < 0.008) return;
  vec2 corner = position.xy * min(2.83, sqrt(2.0 * log(rgba.a / 0.008)));
  vec2 off = corner.x * min(sqrt(big), 512.0) * axis + corner.y * min(sqrt(small), 512.0) * vec2(-axis.y, axis.x);
  gl_Position = clip + vec4(off / uScreen * 2.0 * clip.w, 0.0, 0.0);
  vAt = corner;
  // sheen: how the colour turns with the side it is seen from
  vec3 dir = normalize(transpose(mat3(place)) * (world.xyz - cameraPosition));
  vec3 sheen = 0.4886025 * ${SHEEN.toFixed(1)} * (-dir.y * h0.xyz + dir.z * vec3(h0.w, h1.xy) - dir.x * vec3(h1.zw, h2.x));
  vColor = vec4(clamp(rgba.rgb + sheen, 0.0, 1.0), rgba.a);
}`;
const layerVertex = wallPaint => vertexShader(64, `uniform usampler2D uOwners;\nin uint aSplat;\n${wallPaint?.glsl || ''}`, `int id = int(aSplat);
  uint owner = texelFetch(uOwners, ivec2(id % ${WIDTH}, id / ${WIDTH}), 0).r;
  if (owner == 0u) return;
  int first = id * 3;
  uvec4 a = texelFetch(uSplats, ivec2(first % ${WIDTH * 3}, first / ${WIDTH * 3}), 0);
  uvec4 b = texelFetch(uSplats, ivec2((first + 1) % ${WIDTH * 3}, first / ${WIDTH * 3}), 0);
  uvec4 c = texelFetch(uSplats, ivec2((first + 2) % ${WIDTH * 3}, first / ${WIDTH * 3}), 0);
  vec3 at = uintBitsToFloat(a.xyz);${wallPaint ? '\n  if (wallBit(at, id)) return;' : ''}
  vec4 colour = bytes01(a.w), h0 = bytes11(b.w), h1 = bytes11(c.x), h2 = bytes11(c.y);
  vec2 s0 = unpackHalf2x16(b.x), s1 = unpackHalf2x16(b.y), s2 = unpackHalf2x16(b.z);`);
const FRAGMENT = `
precision highp float;
in vec4 vColor;
in vec2 vAt;
out vec4 outColor;
void main() {
  float a = vColor.a * exp(-0.5 * dot(vAt, vAt));
  outColor = vec4(vColor.rgb * a, a);
}`;

const SORTER = `
let places, owners, n, keys, counts = new Uint32Array(65537);
onmessage = ({ data }) => {
  if (data.places) { places = data.places; owners = data.owners; n = data.owners.length; keys = new Uint16Array(n); return; }
  const { rows, shown } = data;
  let lo = Infinity, hi = -Infinity, many = 0;
  const far = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const o = owners[i];
    if (!o || !shown[o - 1]) { far[i] = NaN; continue; }
    const r = (o - 1) * 4;
    const d = rows[r] * places[i * 3] + rows[r + 1] * places[i * 3 + 1] + rows[r + 2] * places[i * 3 + 2] + rows[r + 3];
    if (d > -0.05) { far[i] = NaN; continue; }
    far[i] = d; many++;
    if (d < lo) lo = d; if (d > hi) hi = d;
  }
  const k = 65535 / Math.max(1e-6, hi - lo);
  counts.fill(0);
  for (let i = 0; i < n; i++) if (far[i] === far[i]) { keys[i] = (far[i] - lo) * k; counts[keys[i] + 1]++; }
  for (let i = 0; i < 65536; i++) counts[i + 1] += counts[i];
  const order = new Uint32Array(many);
  for (let i = 0; i < n; i++) if (far[i] === far[i]) order[counts[keys[i]]++] = i;
  postMessage(order, [order.buffer]);
};`;

/**
 * Draws `splats` with their `owners`. `mesh` goes in the scene; `place(n, matrix | null)` puts piece n (null: away);
 * `update(camera, renderer)` before each frame sorts them from far to near in the background. `onSorted` asks for a frame.
 * `wallPaint`: see createPackedLayer.
 */
export function createSplatLayer(splats, owners, onSorted, wallPaint = null) {
  // only the splats that belong to a piece are kept (most of the room's are its walls and floor, drawn from the scan)
  const keep = [];
  for (let i = 0; i < splats.n; i++) if (owners[i]) keep.push(i);
  const n = keep.length, rows = Math.max(1, Math.ceil(n / WIDTH));
  const data = new Uint32Array(WIDTH * 3 * rows * 4);
  const W = splats.words;
  const places = new Float32Array(n * 3), who = new Uint8Array(WIDTH * rows);
  keep.forEach((from, i) => {
    for (let k = 0; k < 10; k++) data[i * 12 + k] = W[from * 10 + k];
    for (let k = 0; k < 3; k++) places[i * 3 + k] = splats.places[from * 3 + k];
    who[i] = owners[from];
  });
  const make = (array, width, format, type, internal) => {
    const t = new THREE.DataTexture(array, width, rows, format, type);
    t.internalFormat = internal;
    t.minFilter = t.magFilter = THREE.NearestFilter;
    t.needsUpdate = true;
    return t;
  };
  const ownersTexture = make(who, WIDTH, THREE.RedIntegerFormat, THREE.UnsignedByteType, 'R8UI');
  ownersTexture.unpackAlignment = 1;
  const pieces = Array.from({ length: 64 }, () => new THREE.Matrix4());
  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: {
      uSplats: { value: make(data, WIDTH * 3, THREE.RGBAIntegerFormat, THREE.UnsignedIntType, 'RGBA32UI') },
      uOwners: { value: ownersTexture },
      uPieces: { value: pieces },
      uScreen: { value: new THREE.Vector2(1, 1) },
      uMaxY: { value: 999 },
      uFade: { value: new Array(64).fill(1) },
      ...wallPaint?.uniforms
    },
    vertexShader: layerVertex(wallPaint),
    fragmentShader: FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendEquation: THREE.AddEquation
  });
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const order = new THREE.InstancedBufferAttribute(new Uint32Array(n), 1);
  order.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('aSplat', order);
  geometry.instanceCount = 0;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  const worker = new Worker(URL.createObjectURL(new Blob([SORTER], { type: 'text/javascript' })));
  worker.postMessage({ places, owners: who.slice(0, n) });
  let busy = false;
  let last = '';
  worker.onmessage = ({ data: sorted }) => {
    order.array.set(sorted);
    order.clearUpdateRanges();
    order.addUpdateRange(0, sorted.length);
    order.needsUpdate = true;
    geometry.instanceCount = sorted.length;
    busy = false;
    onSorted?.();
  };
  const toEye = new THREE.Matrix4();
  return {
    mesh,
    place(n, matrix) {
      if (matrix) pieces[n].copy(matrix);
      else pieces[n].elements[15] = 0;
      last = '';
    },
    /** How much of piece n shows: 1 whole, 0 nothing (its solid model stands there instead). */
    fade(n, much) { material.uniforms.uFade.value[n] = much; },
    update(camera, renderer) {
      renderer.getDrawingBufferSize(material.uniforms.uScreen.value);
      if (busy) return;
      const key = camera.matrixWorldInverse.elements.map(v => v.toFixed(3)).join();
      if (key === last) return;
      last = key;
      busy = true;
      const eyeRows = new Float32Array(pieces.length * 4);
      pieces.forEach((p, n) => {
        const e = toEye.multiplyMatrices(camera.matrixWorldInverse, p).elements;
        eyeRows.set([e[2], e[6], e[10], e[14]], n * 4);
      });
      worker.postMessage({ rows: eyeRows, shown: pieces.map(p => p.elements[15] > 0.5) });
    },
    dispose() {
      worker.terminate();
      geometry.dispose();
      material.uniforms.uSplats.value.dispose();
      ownersTexture.dispose();
      material.dispose();
    }
  };
}

/**
 * Draws a room with splats: the room itself with smoothed edges (4 samples a pixel), then the splats once per pixel over
 * it. Soft as they are they gain nothing from the smoothing, and blended four times over they made a frame 4x slower.
 * The renderer's own canvas must be made without antialias.
 */
export function createSplatFrame(renderer) {
  const size = new THREE.Vector2();
  const room = new THREE.WebGLRenderTarget(1, 1, { samples: 4, depthTexture: new THREE.DepthTexture(1, 1) });
  room.texture.colorSpace = renderer.outputColorSpace;
  room.texture.internalFormat = 'RGBA8';   // (as its 4-sample side, or the copy between the two is refused)
  room.isXRRenderTarget = true;   // three.js then makes the same colours in it as on the canvas
  const copy = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: { uColour: { value: room.texture }, uDepth: { value: room.depthTexture } },
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `precision highp float;
uniform sampler2D uColour;
uniform highp sampler2D uDepth;
out vec4 outColor;
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  outColor = vec4(texelFetch(uColour, at, 0).rgb, 1.0);
  gl_FragDepth = texelFetch(uDepth, at, 0).r;
}`,
    depthFunc: THREE.AlwaysDepth,
    toneMapped: false
  });
  const sheet = new THREE.Mesh(new THREE.BufferGeometry(), copy);
  sheet.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  sheet.frustumCulled = false;
  const over = new THREE.Scene();
  over.add(sheet);
  return {
    /** `splats`: the splat layer's mesh (in no scene of its own), or null */
    draw(scene, camera, splats) {
      renderer.getDrawingBufferSize(size);
      room.setSize(size.x, size.y);
      renderer.setRenderTarget(room);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      if (splats && splats.parent !== over) over.add(splats);   // (drawn after the sheet: it is see-through)
      renderer.render(over, camera);
    },
    dispose() {
      room.depthTexture.dispose();
      room.dispose();
      copy.dispose();
      sheet.geometry.dispose();
    }
  };
}

/**
 * Triangles that stand off the walls, floor and ceiling inside these pieces' spots, per chunk: leftovers of the scanned
 * surface that would stick out of pieces drawn by splats. `ground(x, z)`: the floor's height.
 */
export function standingInSpots(chunks, items, polygon, ground, ceiling) {
  const spots = items.map(({ scanOrigin: o, dimensions: d }) => ({ x: o.x, z: o.z, c: Math.cos(o.rotation), s: Math.sin(o.rotation), w: d.width / 2 + 0.12, d: d.depth / 2 + 0.12, h: d.height + 0.15 }));
  return chunks.map(c => {
    const P = c.positions;
    const I = c.indices;
    const out = [];
    for (let t = 0; t < I.length / 3; t++) {
      if (c.wallIndices?.[t] === -2) continue;
      const mid = k => (P[I[t * 3] * 3 + k] + P[I[t * 3 + 1] * 3 + k] + P[I[t * 3 + 2] * 3 + k]) / 3;
      const [x, y, z] = [mid(0), mid(1), mid(2)];
      if (y > ceiling - 0.1 || !spots.some(b => y < b.h && Math.abs((x - b.x) * b.c - (z - b.z) * b.s) < b.w && Math.abs((x - b.x) * b.s + (z - b.z) * b.c) < b.d)) continue;
      if (y > ground(x, z) + 0.03 && nearestWall(polygon, x, z).far > 0.05) out.push(t);
    }
    return out;
  });
}

/*
 * The phone's file (splats/crisp.bin, made by cloud/splat-test/phone_splats.mjs): only the splats that are drawn, 32 bytes
 * each, laid out as the texture they become, so the phone has nothing to work out:
 *   4 x uint32: 'CRS1', splats, bytes of the text, hidden triangles
 *   text (JSON, padded to 4 bytes): { ids: the pieces' ids, box: [min x y z, size x y z] (m) }
 *   hidden triangles: chunk and its 3 vertex numbers, uint16 each: scraps of the scanned surface the splats replace
 *   splats, whole rows of PACKED: place in the box 3 x uint16, piece number (from 1; 0: none) uint8, sheen's 9th int8,
 *   colour and opacity 4 x uint8, spread (cm2) 6 x float16, sheen's first 8 x int8
 */
const MAGIC = 0x31535243;
const PACKED = 1024;
const PACKED_WORDS = 8;

/** `owners` count into `ids`; `hide`: [chunk, a, b, c] of each hidden triangle. */
export function packSplats(splats, owners, ids, hide) {
  const drawn = [];
  for (let i = 0; i < splats.n; i++) if (owners[i] && splats.colours[i * 4 + 3] > 2) drawn.push(i);
  const used = ids.filter((_, n) => drawn.some(i => owners[i] === n + 1));
  const numbers = ids.map(id => used.indexOf(id) + 1);
  const P = splats.places;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const i of drawn) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], P[i * 3 + k]); max[k] = Math.max(max[k], P[i * 3 + k]); }
  const size = max.map((v, k) => v - min[k] || 1);
  let text = JSON.stringify({ ids: used, box: [...min, ...size] });
  while (text.length % 4) text += ' ';
  const rows = Math.max(1, Math.ceil(drawn.length / PACKED));
  const start = 16 + text.length + hide.length * 8;
  const buffer = new ArrayBuffer(start + rows * PACKED * PACKED_WORDS * 4);
  new Uint32Array(buffer, 0, 4).set([MAGIC, drawn.length, text.length, hide.length]);
  new Uint8Array(buffer, 16, text.length).set(Array.from(text, c => c.charCodeAt(0)));
  new Uint16Array(buffer, 16 + text.length, hide.length * 4).set(hide.flat());
  const words = new Uint32Array(buffer, start);
  const halves = new Uint16Array(buffer, start);
  const bytes = new Uint8Array(buffer, start);
  const from = new Uint8Array(splats.words.buffer, splats.words.byteOffset);
  drawn.forEach((i, n) => {
    for (let k = 0; k < 3; k++) halves[n * 16 + k] = Math.round((P[i * 3 + k] - min[k]) / size[k] * 65535);
    bytes[n * 32 + 6] = numbers[owners[i] - 1];
    bytes[n * 32 + 7] = from[i * STRIDE + 36];
    words.set(splats.words.subarray(i * 10 + 3, i * 10 + 9), n * PACKED_WORDS + 2);
  });
  return new Uint8Array(buffer);
}

/** The phone's file as read: { n, ids, box, hide, words } or null when it is none. */
export function readPackedSplats(file) {
  if (!file || file.byteLength < 16) return null;
  const bytes = file.byteOffset % 4 ? file.slice() : file;
  const [magic, n, textLength, hidden] = new Uint32Array(bytes.buffer, bytes.byteOffset, 4);
  const start = 16 + textLength + hidden * 8;
  const rows = Math.max(1, Math.ceil(n / PACKED));
  if (magic !== MAGIC || !n || bytes.byteLength !== start + rows * PACKED * PACKED_WORDS * 4) return null;
  let text = '';
  for (let i = 0; i < textLength; i++) text += String.fromCharCode(bytes[16 + i]);
  const { ids, box } = JSON.parse(text);
  if (!Array.isArray(ids) || !ids.length || ids.length > 64 || box?.length !== 6) return null;
  const H = new Uint16Array(bytes.buffer, bytes.byteOffset + 16 + textLength, hidden * 4);
  const hide = Array.from({ length: hidden }, (_, t) => [H[t * 4], H[t * 4 + 1], H[t * 4 + 2], H[t * 4 + 3]]);
  return { n, ids, box, hide, words: new Uint32Array(bytes.buffer, bytes.byteOffset + start, rows * PACKED * PACKED_WORDS) };
}

/** Steps the sort tells apart, over this distance (m): 1.5 mm each. */
const STEPS = 8192;
const FARTHEST = 12;

/**
 * Sorts splats from far to near a few milliseconds at a time: a phone has no background worker, and a whole sort would
 * hold up its frames. By distance from the eye, which turning round does not change: only walking (or moving a piece)
 * asks for a new order.
 */
export function createSlicedSort({ n, ids, box, words }) {
  const Q = new Uint16Array(words.buffer, words.byteOffset, n * 16);
  const B = new Uint8Array(words.buffer, words.byteOffset, n * 32);
  const keys = new Uint16Array(n);
  const counts = new Uint32Array(STEPS + 1);
  const order = new Float32Array(n);
  const eyes = new Float32Array(ids.length * 3);
  const [sx, sy, sz] = [box[3] / 65535, box[4] / 65535, box[5] / 65535];
  let stage = 0;      // 0 at rest, 1 measuring, 2 placing
  let at = 0;
  return {
    order,
    get busy() { return stage > 0; },
    /** `eyeOf(piece, k)`: where one stands, in the piece's scanned place */
    start(eyeOf) {
      for (let p = 0; p < ids.length; p++) for (let k = 0; k < 3; k++) eyes[p * 3 + k] = eyeOf(p, k) - box[k];
      counts.fill(0);
      stage = 1;
      at = 0;
    },
    /** Goes on for about `ms`; true once a whole new order is ready. */
    step(ms) {
      const until = Date.now() + ms;
      const perStep = STEPS / FARTHEST;
      while (stage) {
        const end = Math.min(n, at + 2048);
        if (stage === 1) {
          for (let i = at; i < end; i++) {
            const e = (B[i * 32 + 6] - 1) * 3;
            const dx = Q[i * 16] * sx - eyes[e];
            const dy = Q[i * 16 + 1] * sy - eyes[e + 1];
            const dz = Q[i * 16 + 2] * sz - eyes[e + 2];
            const d = (Math.sqrt(dx * dx + dy * dy + dz * dz) * perStep) | 0;
            const key = d >= STEPS ? 0 : STEPS - 1 - d;
            keys[i] = key;
            counts[key + 1]++;
          }
        } else for (let i = at; i < end; i++) order[counts[keys[i]]++] = i;
        at = end;
        if (at >= n) {
          at = 0;
          if (stage === 2) {
            stage = 0;
            return true;
          }
          for (let k = 0; k < STEPS; k++) counts[k + 1] += counts[k];
          stage = 2;
        }
        if (Date.now() >= until) return false;
      }
      return false;
    }
  };
}

const MOVED = 0.015;
/**
 * Specks lie many deep, so on a phone's whole screen (3 million dots) they take far too long. They are drawn in a picture
 * of at most DOTS dots, which then goes over the room; a phone where frames still take over SLOW_MS gets half the dots,
 * down to FEWEST.
 */
const DOTS = 800000;
const FEWEST = 200000;
const SLOW_MS = 45;
const SLOW_FRAMES = 20;

/**
 * Draws the phone's file. `mesh` goes in the scene: it shows the picture `draw(renderer, scene, camera, now)` makes, to
 * be called right before each frame it is visible in. `place(n, matrix | null)` puts piece n (null: away); `update(camera,
 * ms)` before each frame sorts for up to `ms`, true when a new order is in (draw again); `ready` once there is a first
 * one. `works(renderer)`: whether this phone really draws them, before the solid models are taken away for them.
 * `wallPaint`: { uniforms, glsl } of `bool wallBit(vec3 at, int id)`, true for bits of a painted wall: not drawn.
 */
export function createPackedLayer(packed, wallPaint = null) {
  const { n, ids, box, words } = packed;
  const texture = new THREE.DataTexture(words, PACKED * 2, words.length / (PACKED * PACKED_WORDS), THREE.RGBAIntegerFormat, THREE.UnsignedIntType);
  texture.internalFormat = 'RGBA32UI';
  texture.minFilter = texture.magFilter = THREE.NearestFilter;
  texture.needsUpdate = true;
  const pieces = ids.map(() => new THREE.Matrix4());
  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: {
      uSplats: { value: texture },
      uBoxMin: { value: new THREE.Vector3(box[0], box[1], box[2]) },
      uBoxSize: { value: new THREE.Vector3(box[3], box[4], box[5]) },
      uPieces: { value: pieces },
      uScreen: { value: new THREE.Vector2(1, 1) },
      uMaxY: { value: 999 },
      uFade: { value: ids.map(() => 1) },
      ...wallPaint?.uniforms
    },
    // (the splat's number as a float: whole up to 16 million, and every phone takes it)
    vertexShader: vertexShader(ids.length, `uniform vec3 uBoxMin;\nuniform vec3 uBoxSize;\nin float aSplat;\n${wallPaint?.glsl || ''}`, `int id = int(aSplat + 0.5);
  ivec2 first = ivec2(id % ${PACKED} * 2, id / ${PACKED});
  uvec4 a = texelFetch(uSplats, first, 0);
  uint owner = (a.y >> 16) & 255u;
  if (owner == 0u) return;
  uvec4 b = texelFetch(uSplats, first + ivec2(1, 0), 0);
  vec3 at = uBoxMin + uBoxSize * vec3(uvec3(a.x & 65535u, a.x >> 16, a.y & 65535u)) / 65535.0;
  vec4 colour = bytes01(a.z), h0 = bytes11(b.z), h1 = bytes11(b.w), h2 = bytes11(a.y >> 24);
  vec2 s0 = unpackHalf2x16(a.w), s1 = unpackHalf2x16(b.x), s2 = unpackHalf2x16(b.y);${wallPaint ? '\n  if (wallBit(at, id)) return;' : ''}`),
    fragmentShader: FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendEquation: THREE.AddEquation
  });
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const sort = createSlicedSort(packed);
  const order = new THREE.InstancedBufferAttribute(Float32Array.from({ length: n }, (_, i) => i), 1);
  order.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('aSplat', order);
  geometry.instanceCount = n;
  const specks = new THREE.Mesh(geometry, material);
  specks.frustumCulled = false;
  const alone = new THREE.Scene();
  alone.add(specks);
  const picture = new THREE.WebGLRenderTarget(1, 1);
  // the picture over the whole screen: one triangle
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: { uPicture: { value: picture.texture } },
    vertexShader: 'out vec2 vAt; void main() { vAt = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: 'precision highp float; uniform sampler2D uPicture; in vec2 vAt; out vec4 outColor; void main() { outColor = texture(uPicture, vAt); }',
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendEquation: THREE.AddEquation
  }));
  mesh.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  mesh.visible = false;
  const screen = new THREE.Vector2();
  const clear = new THREE.Color();
  let dots = DOTS;
  let slow = 0;
  let last = 0;
  /** The specks into the picture (w x h), behind what `cover` (a scene that draws only depth) has in front of them. */
  const paint = (renderer, w, h, camera, cover) => {
    if (picture.width !== w || picture.height !== h) picture.setSize(w, h);
    material.uniforms.uScreen.value.set(w, h);
    const before = { target: renderer.getRenderTarget(), alpha: renderer.getClearAlpha(), auto: renderer.autoClear };
    renderer.getClearColor(clear);
    try {
      renderer.setRenderTarget(picture);
      renderer.setClearColor(0x000000, 0);
      renderer.autoClear = false;
      renderer.clear();
      if (cover) renderer.render(cover, camera);
      renderer.render(alone, camera);
    } finally {
      renderer.autoClear = before.auto;
      renderer.setClearColor(clear, before.alpha);
      renderer.setRenderTarget(before.target);
    }
  };
  const eye = new THREE.Vector3();
  const was = new THREE.Vector3(Infinity, 0, 0);
  const local = ids.map(() => new THREE.Vector3());
  const back = new THREE.Matrix4();
  let moved = true;
  let ready = false;
  return {
    mesh,
    ids,
    get ready() { return ready; },
    place(p, matrix) {
      const M = pieces[p];
      if (!matrix) {
        M.elements[15] = 0;
        return;
      }
      if (M.elements.every((v, k) => Math.abs(v - matrix.elements[k]) < 1e-5)) return;
      M.copy(matrix);
      moved = true;
    },
    get dots() { return dots; },
    draw(renderer, cover, camera, now) {
      const took = now - last;
      last = now;
      // (a longer gap: nothing moved in between)
      if (took < 900) slow = took > SLOW_MS ? slow + 1 : Math.max(0, slow - 1);
      if (slow >= SLOW_FRAMES && dots > FEWEST) {
        dots = Math.max(FEWEST, dots / 2);
        slow = 0;
      }
      renderer.getDrawingBufferSize(screen);
      const share = Math.min(1, Math.sqrt(dots / (screen.x * screen.y)));
      paint(renderer, Math.max(1, Math.round(screen.x * share)), Math.max(1, Math.round(screen.y * share)), camera, cover);
    },
    update(camera, ms) {
      if (!sort.busy) {
        eye.setFromMatrixPosition(camera.matrixWorld);
        if (!moved && eye.distanceTo(was) < MOVED) return false;
        was.copy(eye);
        moved = false;
        pieces.forEach((M, p) => {
          if (M.elements[15] > 0.5) local[p].copy(eye).applyMatrix4(back.copy(M).invert());
        });
        sort.start((p, k) => local[p].getComponent(k));
      }
      if (!sort.step(ms)) return false;
      order.array.set(sort.order);
      order.needsUpdate = true;
      ready = true;
      return true;
    },
    works(renderer) {
      const size = 32;
      const camera = new THREE.PerspectiveCamera(60, 1, 0.05, 100);
      const middle = new THREE.Vector3(box[0] + box[3] / 2, box[1] + box[4] / 2, box[2] + box[5] / 2);
      camera.position.set(middle.x, middle.y, middle.z + box[5] / 2 + Math.max(box[3], box[4]));
      camera.updateMatrixWorld();
      const pixels = new Uint8Array(size * size * 4);
      let drawn = 0;
      try {
        paint(renderer, size, size, camera, null);
        renderer.readRenderTargetPixels(picture, 0, 0, size, size, pixels);
        for (let i = 3; i < pixels.length; i += 4) if (pixels[i] > 100) drawn++;
      } catch {
        drawn = 0;
      }
      return drawn >= size;
    },
    dispose() {
      mesh.removeFromParent();
      for (const it of [mesh.geometry, mesh.material, geometry, material, texture, picture]) it.dispose();
    }
  };
}
