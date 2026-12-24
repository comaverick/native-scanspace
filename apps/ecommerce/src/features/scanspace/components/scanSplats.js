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
  return { owners: out, loose };
}

const VERTEX = `
precision highp float;
precision highp int;
precision highp usampler2D;
uniform usampler2D uSplats;
uniform usampler2D uOwners;
uniform mat4 uPieces[${64}];
uniform vec2 uScreen;
uniform float uMaxY;
uniform float uFade[${64}];
in uint aSplat;
out vec4 vColor;
out vec2 vAt;
uvec4 bytes(uint v) { return uvec4(v & 255u, (v >> 8) & 255u, (v >> 16) & 255u, v >> 24); }
vec4 bytes01(uint v) { return vec4(bytes(v)) / 255.0; }
vec4 bytes11(uint v) { return vec4((ivec4(bytes(v)) ^ 128) - 128) / 127.0; }
void main() {
  gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
  int id = int(aSplat);
  uint owner = texelFetch(uOwners, ivec2(id % ${WIDTH}, id / ${WIDTH}), 0).r;
  if (owner == 0u) return;
  int at = id * 3;
  uvec4 a = texelFetch(uSplats, ivec2(at % ${WIDTH * 3}, at / ${WIDTH * 3}), 0);
  uvec4 b = texelFetch(uSplats, ivec2((at + 1) % ${WIDTH * 3}, at / ${WIDTH * 3}), 0);
  uvec4 c = texelFetch(uSplats, ivec2((at + 2) % ${WIDTH * 3}, at / ${WIDTH * 3}), 0);
  mat4 place = uPieces[owner - 1u];
  if (place[3][3] < 0.5) return;
  vec4 world = place * vec4(uintBitsToFloat(a.xyz), 1.0);
  if (world.y > uMaxY) return;
  vec3 eye = (viewMatrix * world).xyz;
  float depth = -eye.z;
  if (depth < 0.08) return;
  vec4 clip = projectionMatrix * vec4(eye, 1.0);
  if (abs(clip.x) > clip.w * 1.3 || abs(clip.y) > clip.w * 1.3) return;
  vec2 s0 = unpackHalf2x16(b.x), s1 = unpackHalf2x16(b.y), s2 = unpackHalf2x16(b.z);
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
  vec4 rgba = bytes01(a.w);
  rgba.a *= thin * uFade[owner - 1u];
  if (rgba.a < 0.008) return;
  vec2 corner = position.xy * min(2.83, sqrt(2.0 * log(rgba.a / 0.008)));
  vec2 off = corner.x * min(sqrt(big), 512.0) * axis + corner.y * min(sqrt(small), 512.0) * vec2(-axis.y, axis.x);
  gl_Position = clip + vec4(off / uScreen * 2.0 * clip.w, 0.0, 0.0);
  vAt = corner;
  // sheen: how the colour turns with the side it is seen from
  vec3 dir = normalize(transpose(mat3(place)) * (world.xyz - cameraPosition));
  vec4 h0 = bytes11(b.w), h1 = bytes11(c.x), h2 = bytes11(c.y);
  vec3 sheen = 0.4886025 * ${SHEEN.toFixed(1)} * (-dir.y * h0.xyz + dir.z * vec3(h0.w, h1.xy) - dir.x * vec3(h1.zw, h2.x));
  vColor = vec4(clamp(rgba.rgb + sheen, 0.0, 1.0), rgba.a);
}`;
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
 */
export function createSplatLayer(splats, owners, onSorted) {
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
      uFade: { value: new Array(64).fill(1) }
    },
    vertexShader: VERTEX,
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
