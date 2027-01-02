/**
 * Splits a scanned room mesh into the room shell (walls, floor, ceiling) and separate furniture pieces, so the
 * pieces can be moved. Works on the chunks from `parseScanMeshBinary`, in room coordinates (floor at y = 0).
 * Pure: no three.js, so the same code runs in the app and in the replay scripts.
 */

const VOXEL = 0.06;
const FLOOR_BAND = 0.08;
/** Flat surfaces lower than this under a piece are floor. */
const UNDER_FLOOR_Y = 0.035;
/** Loose bits up to this many cells (6 cm each) from a piece go with it. */
/** Bits this far outside a piece's footprint still count as torn from it. */
const FRINGE_MARGIN = 0.03;
const ABSORB_CELLS = 2;
const CEILING_BAND = 0.15;
/** Near a wall, nothing this close under the ceiling is furniture: curtain rails, window frame tops, pipes. A wardrobe
 * stays (it is cut there, at most). 194c0d84 had pieces reaching 2.56 m of a 2.68 m room. */
const WALL_TOP_BAND = 0.35;
const WALL_TOP_NEAR_M = 0.5;
/** A piece against a wall that runs along most of it (a window bench, a built-in counter) is part of the room. */
const BUILT_IN_SPAN = 0.8;
const BUILT_IN_GAP_M = 0.2;
// ...or reaches within BUILT_IN_TOP_GAP of the ceiling and runs along this share of a wall
const BUILT_IN_TOP_GAP = 0.3;
const BUILT_IN_TALL_SPAN = 0.6;
const WALL_BAND = 0.07;
// A wall off the room outline (built-in closet, recess): upright plane with this much area, reaching within
// STANDING_TOP_GAP of the ceiling and covering this share of the room height, in 20 cm columns; triangles within
// STANDING_BAND of the wall seen up high there are wall (a scanned wall bulges by a few cm low down, behind furniture)
const STANDING_MIN_AREA = 0.6;
const STANDING_TOP_GAP = 0.2;
const STANDING_MIN_COVER = 0.45;
const STANDING_COLUMN = 0.2;
const STANDING_BAND = 0.15;
/** Pieces lower than this, or smaller, stay part of the room. */
const MIN_HEIGHT = 0.2;
// A low but broad thing lying on the floor still counts (m above the floor, m² of surface and of footprint)
const LYING_MIN_HEIGHT = 0.08;
const LYING_MIN_AREA = 0.5;
// A small thing left on the open floor (shoes, a bag): enough scan to be something, resting on the floor, not tall,
// clear of the walls (what sits against a wall is mostly the wall's own skirting or a socket)
const SMALL_MIN_TRIS = 150;
const SMALL_MAX_BOTTOM = 0.1;
const SMALL_MAX_TOP = 0.6;
const SMALL_MIN_FOOTPRINT = 0.04;
const SMALL_WALL_GAP = 0.15;
const SMALL_MIN_HEIGHT = 0.05;
const SMALL_CELL_WALL_GAP = 0.08;  // a small thing by a wall: most of it (SMALL_CLEAR_SHARE) at least this far off
const SMALL_CLEAR_SHARE = 0.6;     // the wall (plates leaning on it touch it only at the top)
const MIN_BOX_VOLUME = 0.05;
const MIN_TRIANGLES = 60;
const MIN_SURFACE_M2 = 0.15;
/** A piece taller than this with less surface than FIXTURE_MAX_FILL m² per m³ of its box is mostly fixtures: a pipe, a window frame. */
const FIXTURE_HEIGHT = 1.8;
/** ...and one whose tall columns by a wall are fewer than this share of its columns has a pipe or frame joined to it. */
const RISER_MAX_SHARE = 0.3;
const RISER_MAX_COLUMNS = 14;
const FIXTURE_MAX_FILL = 1.0;
/** Columns of cells this close to a wall that rise at least FIXTURE_COLUMN_M are fixtures (pipes, frame sides). */
const FIXTURE_WALL_M = 0.75;
const FIXTURE_COLUMN_M = 1.5;
/** What is left of a fixture piece counts only if it stands on the floor. */
const FIXTURE_REST_MAX_BOTTOM = 0.4;
/** Bits that stick out further than this through a wall are dropped. */
const OUTSIDE_MARGIN = 0.12;
export const MAX_SCANNED_OBJECTS = 40;
/** Pieces joined only by a thin bridge (a chair touching a desk) are split where the bridge is. A cell is inside a
 * piece, not on a bridge, with at least NECK_NEIGHBOURS of its 26 neighbours filled; each part keeps at least
 * NECK_MIN_SHARE of the cells and NECK_MIN_CELLS. */
const NECK_NEIGHBOURS = 12;
const NECK_MIN_SHARE = 0.12;
const NECK_MIN_CELLS = 24;
const NECK_SMOOTH_PASSES = 3;
/** Two parts sharing this share of their floor columns are one stacked piece, unless STACK_GAP_CELLS of empty
 * height run across all those columns. */
const STACK_SHARE = 0.35;
/** Wall bits this close under the ceiling are dropped when filled surfaces stand behind the scan. */
const CEILING_FRINGE_M = 0.12;
const STACK_GAP_CELLS = 2;
/** Once a piece moves, everything within this of its box goes too, and the wall behind it where it stood within
 * SHADOW_WALL_GAP of a wall. */
const MOVED_MARGIN = 0.06;
/** Bits lying on top of a piece often sit a little above its box: cleared this far up. */
const MOVED_TOP_MARGIN = 0.15;
// On the wall behind a tall piece, scraps of what stood on top of it reach higher (a low one keeps its wall)
const MOVED_WALL_TOP_MARGIN = 0.6;
const MOVED_WALL_TALL = 1.2;
const SHADOW_WALL_GAP = 0.35;
/** What stands within this many cells of a piece's own surface (sideways) is hidden with it when it moves. */
const NEAR_PIECE_CELLS = 2;
// Small loose bits (a shoe, a chair leg, a scrap on top of a shelf) close to one piece move with it
// Long thin triangles a piece's scan stretches between its front and what was behind it: fine from where it was
// scanned, torn sheets once it is moved and seen from the side. They stay behind, hidden.
const STRETCH_ASPECT = 8;
const STRETCH_MIN_EDGE = 0.06;
// ...and faces seen almost edge-on from the photo they came from (over ~81 degrees): depth smeared across them
const GRAZING_COS = 0.15;
const ISLAND_CELL = 0.04;
// A clump of fewer triangles than this, not touching the rest of its piece (cells of SPECK_CELL), is a speck
const SPECK_CELL = 0.03;
/** A piece's triangles lying wholly this far above its top are not part of it. */
const ABOVE_PIECE_MARGIN = 0.12;
/** A flat upright sheet of a piece within WALL_SHEET_GAP m of a wall, parallel to it, of at least WALL_SHEET_AREA m²
 * and WALL_SHEET_SPAN m tall, is the room's (a door leaf, a curtain, the wall bulging). */
const WALL_SHEET_GAP = 0.45;
const WALL_SHEET_AREA = 0.25;
const WALL_SHEET_SPAN = 1.3;
const SPECK_MAX_TRIS = 120;
const SPECK_MAX_SHARE = 0.05;
// Passes of peeling ragged edge teeth off a piece, and the most of its triangles that may go that way
const RAGGED_PASSES = 3;
const RAGGED_MAX_SHARE = 0.12;
const ISLAND_MAX_TRIS = 600;
const ISLAND_REACH = 0.25;
const ISLAND_ABOVE = 0.5;
const ISLAND_SHARE = 0.8;
// Two things standing side by side (a tall shelf beside a low rack, a chair beside a desk, drawers behind low bags)
// show as flat top heights with a sharp step between them seen from above: split there when both sides are big
// enough to stand on their own, so thin parts of one thing (a chair's backrest) stay with it
const STEP_CELLS = 2;
const STEP_MIN_SIDE = 0.34;
const STEP_MIN_SHARE = 0.15;
const STEP_FLOOR_Y = 0.3;
// Photo outlines (optional): a piece holding two outlined objects, each with this share of its cells and this width,
// is cut along them
const PHOTO_MIN_SHARE = 0.2;
// Share of a part's cells that may touch another part
const PHOTO_MAX_SEAM = 0.5;
// Share of the smaller part that may sit between cells of the bigger part above and below it
const PHOTO_MAX_INSIDE = 0.65;
const PHOTO_MIN_SIDE = 0.3;
const PHOTO_MIN_CELLS = 20;
const PHOTO_REACH = 0.04;
const FACE_NEIGHBOURS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
// Two pieces on nearly the same floor patch and of similar footprint are one pile cut in two (e.g. its low and high
// part): they merge back. A small thing on a big one (a box on a desk) stays apart: its footprint is much smaller.
const MERGE_OVERLAP = 0.6;
/** Side by side pieces join when their shared faces are this share of the smaller one's cells... */
const JOIN_TOUCH_SHARE = 0.15;
/** ...the lower is at least this share of the taller's height, and together they span at most JOIN_MAX_SIDE m. */
const JOIN_HEIGHT_RATIO = 0.65;
const JOIN_MAX_SIDE = 2.4;
// A group with most of its surface under one photo outline may be this much smaller than a shape-only piece
const OUTLINED_SHARE = 0.6;
const OUTLINED_SIZE_FACTOR = 0.5;
// Rejected groups with at least this many triangles are reported as left behind
const LEFTOVER_MIN_TRIS = 40;
const MERGE_SIZE_RATIO = 0.5;

function insidePolygon(x, z, poly) {
  let isIn = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) isIn = !isIn;
  }
  return isIn;
}

/** Whether a footprint stands against one wall and runs along most of its length (window bench, built-in counter). */
function spansWall(fp, width, depth, poly, span = BUILT_IN_SPAN) {
  const long = Math.max(width, depth);
  const short = Math.min(width, depth);
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len < 0.5 || long < span * len) continue;
    // Its long side runs along this wall (width lies along (cos a, -sin a), depth across it)
    const lx = width >= depth ? Math.cos(fp.rotation) : Math.sin(fp.rotation);
    const lz = width >= depth ? -Math.sin(fp.rotation) : Math.cos(fp.rotation);
    if (Math.abs((lx * (b.x - a.x) + lz * (b.z - a.z)) / len) < 0.85) continue;
    const t = Math.max(0, Math.min(1, ((fp.x - a.x) * (b.x - a.x) + (fp.z - a.z) * (b.z - a.z)) / (len * len)));
    const d = Math.hypot(fp.x - a.x - t * (b.x - a.x), fp.z - a.z - t * (b.z - a.z));
    if (d - short / 2 < BUILT_IN_GAP_M) return true;
  }
  return false;
}

function edgeDistance(x, z, poly) {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(x - a.x - t * dx, z - a.z - t * dz));
  }
  return best;
}

function triangleNormal(P, a, b, c) {
  const ux = P[b * 3] - P[a * 3];
  const uy = P[b * 3 + 1] - P[a * 3 + 1];
  const uz = P[b * 3 + 2] - P[a * 3 + 2];
  const vx = P[c * 3] - P[a * 3];
  const vy = P[c * 3 + 1] - P[a * 3 + 1];
  const vz = P[c * 3 + 2] - P[a * 3 + 2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz);
  return { nx: nx / (len || 1), ny: ny / (len || 1), nz: nz / (len || 1), area: len / 2 };
}

/**
 * The scanned wall can sit a little in front of or behind the room outline. For each wall, finds where most of the
 * upright surface facing that wall really is, within 0.6 m of the outline.
 */
/** The room's walls as the scan has them: per outline edge, its line, inward normal and the scanned wall's offset. */
export function scanWalls(chunks, floorPolygon) {
  return fitWalls(chunks, floorPolygon).map(({ a, len, dx, dz, nx, nz, offset }) => ({ a, len, dx, dz, nx, nz, offset }));
}

/**
 * Scanned bits drawn with a solid piece, without the spikes of wall lying flat on its top against the wall: facing up,
 * all corners within 15 cm of a wall (the photo of the wall behind landed on them). Upright bits stay (a bed post).
 * @param {Array<{positions: Float32Array, indices: Uint32Array}>} chunks
 * @param {Array<{chunk: number, triangles: Iterable<number>}>} parts
 * @param {ReturnType<typeof scanWalls>} walls
 */
export function offWallSpikes(chunks, parts, walls) {
  if (!walls?.length) return parts;
  return parts.map(p => {
    const P = chunks[p.chunk]?.positions, I = chunks[p.chunk]?.indices;
    if (!P) return p;
    return { chunk: p.chunk, triangles: [...p.triangles].filter(t => {
      const n = triangleNormal(P, I[t * 3], I[t * 3 + 1], I[t * 3 + 2]);
      if (Math.abs(n.ny) < WALL_SPIKE_UP) return true;
      const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
      const cx = (P[a] + P[b] + P[c]) / 3, cz = (P[a + 2] + P[b + 2] + P[c + 2]) / 3;
      for (const w of walls) {
        const along = (cx - w.a.x) * w.dx + (cz - w.a.z) * w.dz;
        if (along < -0.1 || along > w.len + 0.1) continue;
        if ([a, b, c].every(v => (P[v] - w.a.x) * w.nx + (P[v + 2] - w.a.z) * w.nz - w.offset < WALL_SPIKE_M)) return false;
      }
      return true;
    }) };
  });
}
const WALL_SPIKE_M = 0.15;
/**
 * A fill patch kept to the room: its triangles that stand out past the room's outline go (a wall's fill running on past
 * the corner, seen from outside in the dollhouse as a flap; the floor's ragged rim and the skirt hanging under it).
 * A wall's own patch may sit a little behind its wall line, along that wall only. surface: 'floor', 'ceiling', 'wallN'...
 * Returns the kept triangles' index, or null when all are kept.
 */
export function patchInRoom(positions, index, polygon, surface) {
  if (!polygon?.length || polygon.length < 3) return null;
  const own = /^wall(\d+)$/.test(surface) ? Number(surface.slice(4)) : -1;
  const upright = /^(wall|stand)/.test(surface), flat = surface === 'floor' || surface === 'ceiling';
  const n = polygon.length;
  // which side of wall i a point is on (metres; above 0 is outside)
  const out = (i, x, z) => {
    const a = polygon[(i + n) % n], b = polygon[(i + 1 + n) % n];
    const dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz) || 1;
    return ((x - a.x) * dz - (z - a.z) * dx) / l * turn;
  };
  let area = 0;
  for (let i = 0; i < n; i++) area += polygon[i].x * polygon[(i + 1) % n].z - polygon[(i + 1) % n].x * polygon[i].z;
  const turn = area > 0 ? 1 : -1;
  const inside = (x, z) => {
    let r = false;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const a = polygon[i], b = polygon[j];
      if ((a.z > z) !== (b.z > z) && x < (b.x - a.x) * (z - a.z) / (b.z - a.z) + a.x) r = !r;
    }
    return r;
  };
  const kept = [];
  for (let t = 0; t < index.length; t += 3) {
    let x = 0, z = 0, low = Infinity;
    for (let k = 0; k < 3; k++) { const v = index[t + k] * 3; x += positions[v]; z += positions[v + 2]; low = Math.min(low, positions[v + 1]); }
    x /= 3; z /= 3;
    // (the skirt hanging under the floor's rim: teeth along the floor's edge in the dollhouse)
    if (low < -0.04) continue;
    if (upright || flat) {
      const v0 = index[t] * 3, v1 = index[t + 1] * 3, v2 = index[t + 2] * 3;
      const ax = positions[v1] - positions[v0], ay = positions[v1 + 1] - positions[v0 + 1], az = positions[v1 + 2] - positions[v0 + 2];
      const bx = positions[v2] - positions[v0], by = positions[v2 + 1] - positions[v0 + 1], bz = positions[v2 + 2] - positions[v0 + 2];
      const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
      const level = Math.abs(ny) / (Math.hypot(nx, ny, nz) || 1);
      // (a wall's fill lying flat: shelves of it standing out from the wall; a floor's fill standing up)
      if (upright ? level > 0.7 : level < 0.5) continue;
    }
    let keep = inside(x, z);
    if (!keep) {
      let best = Infinity, edge = -1, along = 0, len = 1;
      for (let i = 0; i < n; i++) {
        const a = polygon[i], b = polygon[(i + 1) % n];
        const dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz || 1;
        const u = ((x - a.x) * dx + (z - a.z) * dz) / l2, c = Math.max(0, Math.min(1, u));
        const d = Math.hypot(x - a.x - c * dx, z - a.z - c * dz);
        if (d < best) { best = d; edge = i; along = u; len = Math.sqrt(l2); }
      }
      keep = best < PATCH_OUT_M || (edge === own && best < PATCH_BEHIND_M && along > -PATCH_OUT_M / len && along < 1 + PATCH_OUT_M / len
        && out(own - 1, x, z) < PATCH_OUT_M && out(own + 1, x, z) < PATCH_OUT_M);
    }
    if (keep) kept.push(index[t], index[t + 1], index[t + 2]);
  }
  return kept.length === index.length ? null : kept;
}
/**
 * The floor's fill drawn out to the walls: the vertices on its open edge that lie just short of a wall line (or just past
 * it) are put on the line, so its edge is straight where it meets the wall instead of a row of teeth with dark between.
 * Returns new positions, or null when none moved.
 */
export function patchRimToWalls(positions, index, polygon, reach = 0.12) {
  if (!polygon?.length || polygon.length < 3) return null;
  const count = new Map();
  for (let t = 0; t < index.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = index[t + k], b = index[t + (k + 1) % 3];
      const key = a < b ? a * 4194304 + b : b * 4194304 + a;
      count.set(key, (count.get(key) || 0) + 1);
    }
  }
  const rim = new Set();
  for (const [key, c] of count) if (c === 1) { rim.add(Math.floor(key / 4194304)); rim.add(key % 4194304); }
  let out = null;
  const n = polygon.length;
  for (const v of rim) {
    const x = positions[v * 3], z = positions[v * 3 + 2];
    let best = Infinity, px = 0, pz = 0;
    for (let i = 0; i < n; i++) {
      const a = polygon[i], b = polygon[(i + 1) % n];
      const dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz || 1;
      const u = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / l2));
      const qx = a.x + u * dx, qz = a.z + u * dz, d = Math.hypot(x - qx, z - qz);
      if (d < best) { best = d; px = qx; pz = qz; }
    }
    if (best > 1e-4 && best < reach) {
      out ||= Float32Array.from(positions);
      out[v * 3] = px;
      out[v * 3 + 2] = pz;
    }
  }
  return out;
}

const PATCH_OUT_M = 0.04;
const PATCH_BEHIND_M = 0.4;

/**
 * The scanned bits drawn with a solid model (`extra`) without the flat scraps of floor at its feet: once the piece is
 * moved, or under a new floor, they are grey shards of the old floor lying by it.
 */
export function offFloorScraps(chunks, parts) {
  return parts.map(p => {
    const P = chunks[p.chunk]?.positions, I = chunks[p.chunk]?.indices;
    if (!P) return p;
    return { chunk: p.chunk, triangles: [...p.triangles].filter(t => {
      const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
      if (Math.max(P[a + 1], P[b + 1], P[c + 1]) >= FLOOR_SCRAP_M) return true;
      return Math.abs(triangleNormal(P, I[t * 3], I[t * 3 + 1], I[t * 3 + 2]).ny) < 0.8;
    }) };
  });
}
const FLOOR_SCRAP_M = 0.12;
const WALL_SPIKE_UP = 0.55;

function fitWalls(chunks, poly) {
  let signed = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    signed += a.x * b.z - b.x * a.z;
  }
  const inwardSign = signed > 0 ? 1 : -1;
  const walls = poly.map((a, i) => {
    const b = poly[(i + 1) % poly.length];
    const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    const dx = (b.x - a.x) / len;
    const dz = (b.z - a.z) / len;
    // Inward normal, so a positive distance is inside the room
    return { a, len, dx, dz, nx: -dz * inwardSign, nz: dx * inwardSign, bins: new Float64Array(61), offset: 0 };
  });
  for (const chunk of chunks) {
    const P = chunk.positions;
    const I = chunk.indices;
    for (let t = 0; t < I.length; t += 3) {
      const n = triangleNormal(P, I[t], I[t + 1], I[t + 2]);
      if (Math.abs(n.ny) > 0.3) continue;
      const x = (P[I[t] * 3] + P[I[t + 1] * 3] + P[I[t + 2] * 3]) / 3;
      const z = (P[I[t] * 3 + 2] + P[I[t + 1] * 3 + 2] + P[I[t + 2] * 3 + 2]) / 3;
      for (const w of walls) {
        if (Math.abs(n.nx * w.nx + n.nz * w.nz) < 0.9) continue;
        const along = (x - w.a.x) * w.dx + (z - w.a.z) * w.dz;
        if (along < 0.1 || along > w.len - 0.1) continue;
        const d = (x - w.a.x) * w.nx + (z - w.a.z) * w.nz;
        if (d < -0.3 || d > 0.6) continue;
        w.bins[Math.floor((d + 0.3) / 0.015)] += n.area;
      }
    }
  }
  for (const w of walls) {
    let best = -1;
    let total = 0;
    w.bins.forEach((v, i) => {
      total += v;
      // Strongest 4.5 cm band
      const band = v + (w.bins[i - 1] || 0) + (w.bins[i + 1] || 0);
      if (best < 0 || band > best.band) best = { i, band };
    });
    w.offset = total > 0 && best.band > 0.05 ? (best.i + 0.5) * 0.015 - 0.3 : 0;
  }
  return walls;
}

/**
 * Walls the room outline does not know about: a closet or bathroom built into a corner, a recess, a wall that bulges
 * off the outline. Any upright flat surface that runs from low down up to the ceiling is wall, wherever it stands, and
 * never part of a piece. Returns, per chunk, a flag per triangle.
 */
function* findStandingWalls(chunks, ceilingHeight) {
  const flags = chunks.map(c => new Uint8Array(c.indices.length / 3));
  const tris = [];
  for (const [ci, chunk] of chunks.entries()) {
    yield;
    const P = chunk.positions;
    const I = chunk.indices;
    for (let t = 0; t < I.length / 3; t++) {
      const a = I[t * 3], b = I[t * 3 + 1], c = I[t * 3 + 2];
      const n = triangleNormal(P, a, b, c);
      if (Math.abs(n.ny) > 0.3 || !(n.area > 0)) continue;
      const x = (P[a * 3] + P[b * 3] + P[c * 3]) / 3;
      const y = (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3;
      const z = (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3;
      if (!Number.isFinite(x + y + z)) continue;
      // direction folded to half a turn, so both sides of a wall vote for the same plane
      let ang = Math.atan2(n.nz, n.nx);
      if (ang < 0) ang += Math.PI;
      if (ang >= Math.PI) ang -= Math.PI;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      tris.push({ ci, t, x, y, z, ang, off: x * ca + z * sa, area: n.area });
    }
  }
  yield;
  const ANG_BINS = 60; // 3 degrees
  const OFF_BIN = 0.04;
  const votes = new Map();
  for (const q of tris) {
    const key = `${Math.floor(q.ang / Math.PI * ANG_BINS) % ANG_BINS},${Math.floor(q.off / OFF_BIN)}`;
    votes.set(key, (votes.get(key) || 0) + q.area);
  }
  const peaks = [...votes].filter(([key, v]) => {
    if (v < STANDING_MIN_AREA) return false;
    const [ai, oi] = key.split(',').map(Number);
    for (let da = -1; da <= 1; da++) for (let d0 = -2; d0 <= 2; d0++) {
      if (!da && !d0) continue;
      if ((votes.get(`${(ai + da + ANG_BINS) % ANG_BINS},${oi + d0}`) || 0) > v) return false;
    }
    return true;
  });
  const top = ceilingHeight - STANDING_TOP_GAP;
  for (const [key] of peaks) {
    yield;
    const [ai, oi] = key.split(',').map(Number);
    const ang = (ai + 0.5) / ANG_BINS * Math.PI;
    const off = (oi + 0.5) * OFF_BIN;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const inliers = tris.filter(q => {
      let da = Math.abs(q.ang - ang);
      da = Math.min(da, Math.PI - da);
      return da < 0.35 && Math.abs(q.off - off) < 0.25;
    });
    // columns 20 cm wide along the plane: a column that reaches the ceiling and covers enough height is wall
    const cols = new Map();
    for (const q of inliers) {
      const u = Math.floor((-q.x * sa + q.z * ca) / STANDING_COLUMN);
      let col = cols.get(u);
      if (!col) cols.set(u, col = { maxY: -Infinity, bands: new Set(), offs: [], topOffs: [] });
      col.maxY = Math.max(col.maxY, q.y);
      col.bands.add(Math.floor(q.y / 0.1));
      col.offs.push(q.off);
      // up high, above the furniture, the column shows the wall itself
      if (q.y > ceilingHeight * 0.6) col.topOffs.push(q.off);
    }
    const isWall = u => {
      const col = cols.get(u);
      return col && col.maxY > top && col.bands.size * 0.1 > STANDING_MIN_COVER * ceilingHeight;
    };
    const median = u => {
      const col = cols.get(u);
      if (col.median === undefined) {
        const o = (col.topOffs.length >= 3 ? col.topOffs : col.offs).slice().sort((p, q) => p - q);
        col.median = o[o.length >> 1];
      }
      return col.median;
    };
    yield;
    for (const q of inliers) {
      const u = Math.floor((-q.x * sa + q.z * ca) / STANDING_COLUMN);
      const near = [u, u - 1, u + 1].find(isWall);
      if (near === undefined) continue;
      if (Math.abs(q.off - median(near)) < STANDING_BAND) flags[q.ci][q.t] = 1;
    }
  }
  return flags;
}

/** Smallest rectangle around the points, turned in 2 degree steps. */
function fitFootprint(points) {
  let best = null;
  for (let deg = 0; deg < 90; deg += 2) {
    const a = (deg * Math.PI) / 180;
    const c = Math.cos(a);
    const s = Math.sin(a);
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const [x, z] of points) {
      const u = x * c - z * s;
      const v = x * s + z * c;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const areaUV = (maxU - minU) * (maxV - minV);
    if (!best || areaUV < best.area) best = { area: areaUV, a, minU, maxU, minV, maxV };
  }
  const { a, minU, maxU, minV, maxV } = best;
  const cu = (minU + maxU) / 2;
  const cv = (minV + maxV) / 2;
  const c = Math.cos(a);
  const s = Math.sin(a);
  // Inverse of (u, v) = R(a) * (x, z); the same angle is the object's rotation in domain.footprint
  return {
    x: cu * c + cv * s,
    z: -cu * s + cv * c,
    rotation: a,
    width: maxU - minU,
    depth: maxV - minV
  };
}

/**
 * @returns {{ objects: Array, triangles: Map<string, Array<{chunk: number, triangles: Uint32Array}>>, under: Map, stats: Array }}
 *   `objects` are ready for room.placedProducts; `triangles` maps each object's scanSourceId to its triangles and
 *   `under` to the flat floor it stood on.
 */
function photoLookup(photoLabels) {
  if (!photoLabels?.points?.length) return null;
  const cell = PHOTO_REACH;
  const grid = new Map();
  photoLabels.points.forEach((p, i) => {
    if (photoLabels.labels[i] < 0) return;
    const k = `${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)},${Math.floor(p[2] / cell)}`;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(i);
  });
  return (x, y, z) => {
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    let best = -1, bd = cell * cell;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
      for (const i of grid.get(`${cx + a},${cy + b},${cz + c}`) || []) {
        const p = photoLabels.points[i];
        const d = (p[0] - x) ** 2 + (p[1] - y) ** 2 + (p[2] - z) ** 2;
        if (d < bd) { bd = d; best = photoLabels.labels[i]; }
      }
    }
    return best;
  };
}

/** `photoLabels` ({ points: [[x, y, z]], labels: [n] }, optional) names the outlined object of mesh points as photos
 * see them; pieces that hold two big ones are cut between them. */
export function segmentScanObjects(...args) {
  return finish(segmentScanObjectsSteps(...args));
}

/** The same a little at a time: a phone takes seconds for it, and answers no tap while one step runs. */
export function* segmentScanObjectsSteps(chunks, floorPolygon, ceilingHeight, photoLabels = null) {
  const poly = floorPolygon;
  const photoAt = photoLookup(photoLabels);
  const ceilingY = ceilingHeight - CEILING_BAND;
  const walls = fitWalls(chunks, poly);
  yield;
  walls.standing = yield* findStandingWalls(chunks, ceilingHeight);
  const voxels = new Map();
  const triVoxel = [];

  for (const [ci, chunk] of chunks.entries()) {
    yield;
    const P = chunk.positions;
    const I = chunk.indices;
    const W = chunk.wallIndices;
    const keys = new Int32Array(I.length / 3).fill(-1);
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t];
      const b = I[t + 1];
      const c = I[t + 2];
      let shellVotes = 0;
      for (const v of [a, b, c]) {
        const w = Math.round(W[v]);
        if (w >= 0 || w === -2) shellVotes++;
      }
      if (shellVotes >= 2) continue;
      const x = (P[a * 3] + P[b * 3] + P[c * 3]) / 3;
      const y = (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3;
      const z = (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3;
      if (!Number.isFinite(x + y + z) || y < FLOOR_BAND || y > ceilingY) continue;
      if (y > ceilingHeight - WALL_TOP_BAND && edgeDistance(x, z, poly) < WALL_TOP_NEAR_M) continue;
      if (!insidePolygon(x, z, poly) && edgeDistance(x, z, poly) > OUTSIDE_MARGIN + 0.3) continue;
      const n = triangleNormal(P, a, b, c);
      if (isWallShell(walls, x, z, n, ci, t / 3)) continue;
      const key = `${Math.floor(x / VOXEL)},${Math.floor(y / VOXEL)},${Math.floor(z / VOXEL)}`;
      let cell = voxels.get(key);
      if (!cell) {
        cell = { id: voxels.size, key, x, y, z, label: -1, area: 0 };
        voxels.set(key, cell);
      }
      cell.area += n.area;
      keys[t / 3] = cell.id;
      if (photoAt) {
        const l = photoAt(x, y, z);
        if (l >= 0) {
          if (!cell.photo) cell.photo = new Map();
          cell.photo.set(l, (cell.photo.get(l) || 0) + n.area);
        }
      }
    }
    triVoxel.push(keys);
  }
  yield;

  // Pieces are voxels that share a face
  const cells = [...voxels.values()];
  let labelCount = 0;
  for (const start of cells) {
    if (start.label >= 0) continue;
    start.label = labelCount;
    const stack = [start];
    while (stack.length) {
      const cur = stack.pop();
      const [cx, cy, cz] = cur.key.split(',').map(Number);
      for (const [dx, dy, dz] of FACE_NEIGHBOURS) {
        const n = voxels.get(`${cx + dx},${cy + dy},${cz + dz}`);
        if (n && n.label < 0) {
          n.label = labelCount;
          stack.push(n);
        }
      }
    }
    labelCount++;
  }
  yield;

  const groups = Array.from({ length: labelCount }, () => ({ cells: [], tris: 0, area: 0, minY: Infinity, maxY: -Infinity }));
  for (const cell of cells) {
    const g = groups[cell.label];
    g.cells.push(cell);
    g.area += cell.area;
    g.minY = Math.min(g.minY, cell.y);
    g.maxY = Math.max(g.maxY, cell.y);
  }
  triVoxel.forEach(keys => {
    for (const id of keys) if (id >= 0) groups[cells[id].label].tris++;
  });

  const fixtureCells = new Set();
  // A sparse, tall piece is a pipe or window frame joined to whatever stands near it: drop the cells that rise along a
  // wall and look again at what is left.
  const splitFixture = g => {
    const columns = new Map();
    for (const cell of g.cells) {
      const [cx, cy, cz] = cell.key.split(',').map(Number);
      const key = `${cx},${cz}`;
      let col = columns.get(key);
      if (!col) {
        col = { minY: cy, maxY: cy, cells: [], x: (cx + 0.5) * VOXEL, z: (cz + 0.5) * VOXEL };
        columns.set(key, col);
      }
      col.minY = Math.min(col.minY, cy);
      col.maxY = Math.max(col.maxY, cy);
      col.cells.push(cell);
    }
    const rest = [];
    for (const col of columns.values()) {
      const fixture = (col.maxY - col.minY + 1) * VOXEL >= FIXTURE_COLUMN_M && wallDistance(walls, poly, col.x, col.z) < FIXTURE_WALL_M;
      for (const cell of col.cells) {
        if (fixture) {
          fixtureCells.add(cell.id);
          cell.label = -2;
        } else {
          cell.label = -1;
          rest.push(cell);
        }
      }
    }
    const restKeys = new Map(rest.map(c => [c.key, c]));
    const parts = [];
    for (const start of rest) {
      if (start.label >= 0) continue;
      const label = groups.length;
      const part = { cells: [], tris: 0, area: 0, minY: Infinity, maxY: -Infinity, fromFixture: true };
      groups.push(part);
      start.label = label;
      const stack = [start];
      while (stack.length) {
        const cur = stack.pop();
        part.cells.push(cur);
        part.area += cur.area;
        part.minY = Math.min(part.minY, cur.y);
        part.maxY = Math.max(part.maxY, cur.y);
        const [cx, cy, cz] = cur.key.split(',').map(Number);
        for (const [dx, dy, dz] of FACE_NEIGHBOURS) {
          const n = restKeys.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (n && n.label < 0) {
            n.label = label;
            stack.push(n);
          }
        }
      }
      parts.push(label);
    }
    triVoxel.forEach(keys => {
      for (const id of keys) {
        if (id >= 0 && cells[id].label >= 0 && groups[cells[id].label].fromFixture && parts.includes(cells[id].label)) {
          groups[cells[id].label].tris++;
        }
      }
    });
    return parts;
  };

  const NEIGHBOURS_26 = [];
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
    if (dx || dy || dz) NEIGHBOURS_26.push([dx, dy, dz]);
  }
  const splitNecks = g => {
    if (g.cells.length < 2 * NECK_MIN_CELLS) return null;
    const inGroup = new Map(g.cells.map(c => [c.key, c]));
    const near = c => {
      const [cx, cy, cz] = c.key.split(',').map(Number);
      return NEIGHBOURS_26.map(([dx, dy, dz]) => inGroup.get(`${cx + dx},${cy + dy},${cz + dz}`)).filter(Boolean);
    };
    const core = new Set(g.cells.filter(c => near(c).length >= NECK_NEIGHBOURS));
    const seedOf = new Map();
    const seeds = [];
    for (const start of core) {
      if (seedOf.has(start)) continue;
      const members = [start];
      seedOf.set(start, seeds.length);
      for (let i = 0; i < members.length; i++) {
        for (const n of near(members[i])) {
          if (core.has(n) && !seedOf.has(n)) { seedOf.set(n, seeds.length); members.push(n); }
        }
      }
      seeds.push(members);
    }
    const minCells = Math.max(NECK_MIN_CELLS, NECK_MIN_SHARE * g.cells.length);
    const big = seeds.map((m, i) => (m.length >= minCells ? i : -1)).filter(i => i >= 0);
    if (big.length < 2) return null;
    // Every cell goes to the nearest big core, by steps through the piece
    const owner = new Map();
    let frontier = [];
    big.forEach((si, n) => seeds[si].forEach(c => { owner.set(c, n); frontier.push(c); }));
    while (frontier.length) {
      const next = [];
      for (const c of frontier) {
        for (const n of near(c)) {
          if (!owner.has(n)) { owner.set(n, owner.get(c)); next.push(n); }
        }
      }
      frontier = next;
    }
    // Bits that ended up with one part but are mostly held by the other go over to it
    for (let pass = 0; pass < NECK_SMOOTH_PASSES; pass++) {
      const moves = [];
      for (const c of g.cells) {
        const votes = new Map();
        for (const n of near(c)) votes.set(owner.get(n), (votes.get(owner.get(n)) || 0) + 1);
        const mine = votes.get(owner.get(c)) || 0;
        let best = owner.get(c);
        let bestVotes = mine;
        for (const [o, v] of votes) if (v > bestVotes) { best = o; bestVotes = v; }
        if (best !== owner.get(c) && bestVotes >= mine + 3) moves.push([c, best]);
      }
      if (!moves.length) break;
      for (const [c, o] of moves) owner.set(c, o);
    }
    // Parts stacked over the same floor are one tall piece (a shelf: its sides run the whole height), unless an
    // empty band of height runs right across everything they share
    const columnsOf = n => {
      const cols = new Map();
      for (const c of g.cells) {
        if (owner.get(c) !== n) continue;
        const [cx, cy, cz] = c.key.split(',').map(Number);
        const k = `${cx},${cz}`;
        if (!cols.has(k)) cols.set(k, new Set());
        cols.get(k).add(cy);
      }
      return cols;
    };
    const partCols = big.map((_, n) => columnsOf(n));
    for (let i = 0; i < partCols.length; i++) {
      for (let j = i + 1; j < partCols.length; j++) {
        const levels = new Set();
        let shared = 0;
        for (const [k, ys] of partCols[i]) {
          const other = partCols[j].get(k);
          if (!other) continue;
          shared++;
          for (const y of ys) levels.add(y);
          for (const y of other) levels.add(y);
        }
        if (shared <= STACK_SHARE * Math.min(partCols[i].size, partCols[j].size)) continue;
        const ys = [...levels].sort((x, y) => x - y);
        let gap = 0;
        for (let q = 1; q < ys.length; q++) gap = Math.max(gap, ys[q] - ys[q - 1] - 1);
        if (gap < STACK_GAP_CELLS) return null;
      }
    }
    const parts = big.map(() => {
      const label = groups.length;
      groups.push({ cells: [], tris: 0, area: 0, minY: Infinity, maxY: -Infinity, fromFixture: g.fromFixture, fromSplit: true });
      return label;
    });
    for (const c of g.cells) {
      const part = groups[parts[owner.get(c) ?? 0]];
      c.label = parts[owner.get(c) ?? 0];
      part.cells.push(c);
      part.area += c.area;
      part.minY = Math.min(part.minY, c.y);
      part.maxY = Math.max(part.maxY, c.y);
    }
    triVoxel.forEach(keys => {
      for (const id of keys) {
        if (id >= 0 && parts.includes(cells[id].label)) groups[cells[id].label].tris++;
      }
    });
    return parts;
  };

  const splitSteps = g => {
    const cols = new Map();
    for (const c of g.cells) {
      const [cx, cy, cz] = c.key.split(',').map(Number);
      const k = `${cx},${cz}`;
      let col = cols.get(k);
      if (!col) { col = { cx, cz, top: cy, cells: [], region: -1 }; cols.set(k, col); }
      col.top = Math.max(col.top, cy);
      col.cells.push(c);
    }
    // a column's top is the median of itself and its neighbours, so one stray high bit does not make a step
    for (const col of cols.values()) {
      const tops = [];
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
        const n = cols.get(`${col.cx + dx},${col.cz + dz}`);
        if (n) tops.push(n.top);
      }
      tops.sort((x, y) => x - y);
      col.level = tops[tops.length >> 1];
    }
    // regions grow from the most common top heights, each keeping within a step of where it started (a slope of
    // small steps does not chain one height into the next)
    const count = new Map();
    for (const col of cols.values()) count.set(col.level, (count.get(col.level) || 0) + 1);
    const order = [...cols.values()].sort((p, q) => count.get(q.level) - count.get(p.level) || q.level - p.level);
    const regions = [];
    for (const start of order) {
      if (start.region >= 0) continue;
      const members = [start];
      start.region = regions.length;
      for (let i = 0; i < members.length; i++) {
        const m = members[i];
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const n = cols.get(`${m.cx + dx},${m.cz + dz}`);
          if (n && n.region < 0 && Math.abs(n.level - start.level) <= STEP_CELLS) { n.region = regions.length; members.push(n); }
        }
      }
      regions.push(members);
    }
    if (regions.length < 2) return null;
    const total = cols.size;
    const big = [];
    regions.forEach((members, r) => {
      if (members.length < STEP_MIN_SHARE * total) return;
      const fp = fitFootprint(members.map(m => [(m.cx + 0.5) * VOXEL, (m.cz + 0.5) * VOXEL]));
      if (Math.min(fp.width, fp.depth) + VOXEL < STEP_MIN_SIDE) return;
      // it has to stand on the floor by itself
      if (!members.some(m => m.cells.some(c => c.y < STEP_FLOOR_Y))) return;
      big.push(r);
    });
    if (big.length < 2) return null;
    // the rest of the columns go to the big region they touch most, step by step outwards
    const owner = new Map();
    let frontier = [];
    big.forEach((r, n) => regions[r].forEach(m => { owner.set(m, n); frontier.push(m); }));
    while (frontier.length) {
      const next = [];
      for (const m of frontier) {
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
          const n = cols.get(`${m.cx + dx},${m.cz + dz}`);
          if (n && !owner.has(n)) { owner.set(n, owner.get(m)); next.push(n); }
        }
      }
      frontier = next;
    }
    // Columns blur things that lean on each other (bags against a drawer front): in 3D, each part grows out from the
    // cells in the middle of its own columns, and every cell goes to the part that reaches it first
    const cellOwner = new Map();
    let front3 = [];
    for (const col of cols.values()) {
      const o = owner.get(col);
      let inner = true;
      for (let dx = -1; dx <= 1 && inner; dx++) for (let dz = -1; dz <= 1; dz++) {
        const n = cols.get(`${col.cx + dx},${col.cz + dz}`);
        if (!n || owner.get(n) !== o) { inner = false; break; }
      }
      if (!inner) continue;
      for (const c of col.cells) { cellOwner.set(c, o); front3.push(c); }
    }
    const inGroup = new Map(g.cells.map(c => [c.key, c]));
    while (front3.length) {
      const next = [];
      for (const c of front3) {
        const [cx, cy, cz] = c.key.split(',').map(Number);
        for (const [dx, dy, dz] of NEIGHBOURS_26) {
          const n = inGroup.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (n && !cellOwner.has(n)) { cellOwner.set(n, cellOwner.get(c)); next.push(n); }
        }
      }
      front3 = next;
    }
    const parts = big.map(() => {
      const label = groups.length;
      groups.push({ cells: [], tris: 0, area: 0, minY: Infinity, maxY: -Infinity, fromFixture: g.fromFixture, fromSplit: true, fromStep: true });
      return label;
    });
    for (const col of cols.values()) {
      for (const c of col.cells) {
        const label = parts[cellOwner.get(c) ?? owner.get(col) ?? 0];
        const part = groups[label];
        c.label = label;
        part.cells.push(c);
        part.area += c.area;
        part.minY = Math.min(part.minY, c.y);
        part.maxY = Math.max(part.maxY, c.y);
      }
    }
    triVoxel.forEach(keys => {
      for (const id of keys) {
        if (id >= 0 && parts.includes(cells[id].label)) groups[cells[id].label].tris++;
      }
    });
    return parts;
  };

  // Two outlined objects in one piece, each big enough: every cell goes to the object most of it shows, cells without one
  // to the nearest object through the piece
  const splitByPhoto = g => {
    if (!photoAt) return null;
    const own = new Map();
    const count = new Map();
    for (const c of g.cells) {
      if (!c.photo) continue;
      let best = -1, bw = 0, sum = 0;
      for (const [l, w] of c.photo) { sum += w; if (w > bw) { bw = w; best = l; } }
      if (bw < 0.5 * sum) continue;
      own.set(c, best);
      count.set(best, (count.get(best) || 0) + 1);
    }
    const big = [...count].filter(([l, n]) => {
      if (n < PHOTO_MIN_CELLS || n < PHOTO_MIN_SHARE * g.cells.length) return false;
      const fp = fitFootprint(g.cells.filter(c => own.get(c) === l).map(c => [c.x, c.z]));
      return Math.max(fp.width, fp.depth) + VOXEL >= PHOTO_MIN_SIDE;
    }).map(([l]) => l);
    // One outlined object stands out and the rest of the piece is many smaller ones (a desk under its laptop and screen):
    // the rest together is the second object
    if (big.length === 1) {
      const rest = g.cells.filter(c => own.has(c) && own.get(c) !== big[0]);
      if (rest.length >= PHOTO_MIN_CELLS && rest.length >= PHOTO_MIN_SHARE * g.cells.length) {
        const fp = fitFootprint(rest.map(c => [c.x, c.z]));
        if (Math.max(fp.width, fp.depth) + VOXEL >= PHOTO_MIN_SIDE) {
          for (const c of rest) own.set(c, -100);
          big.push(-100);
        }
      }
    }
    if (big.length < 2) return null;
    const owner = new Map();
    let front = [];
    for (const c of g.cells) if (big.includes(own.get(c))) { owner.set(c, big.indexOf(own.get(c))); front.push(c); }
    const inGroup = new Map(g.cells.map(c => [c.key, c]));
    while (front.length) {
      const next = [];
      for (const c of front) {
        const [cx, cy, cz] = c.key.split(',').map(Number);
        for (const [dx, dy, dz] of NEIGHBOURS_26) {
          const n = inGroup.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (n && !owner.has(n)) { owner.set(n, owner.get(c)); next.push(n); }
        }
      }
      front = next;
    }
    // Parts must touch only along a seam: a piece cut into interleaved halves is one thing seen badly
    const size = big.map(() => 0);
    const seam = big.map(() => 0);
    for (const c of g.cells) {
      const o = owner.get(c) ?? 0;
      size[o]++;
      const [cx, cy, cz] = c.key.split(',').map(Number);
      for (const [dx, dy, dz] of FACE_NEIGHBOURS) {
        const n = inGroup.get(`${cx + dx},${cy + dy},${cz + dz}`);
        if (n && (owner.get(n) ?? 0) !== o) { seam[o]++; break; }
      }
    }
    if (seam.some((s, i) => s > PHOTO_MAX_SEAM * size[i])) return null;
    // A part held inside the other (things on the shelves of a shelf: shelf above and below them) moves with it
    const cols = big.map(() => new Map());
    for (const c of g.cells) {
      const [cx, cy, cz] = c.key.split(',').map(Number);
      const m = cols[owner.get(c) ?? 0];
      const k = cx + ',' + cz;
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(cy);
    }
    for (let a = 0; a < big.length; a++) {
      for (let b = 0; b < big.length; b++) {
        if (a === b || size[b] > size[a]) continue;
        let held = 0;
        for (const c of g.cells) {
          if ((owner.get(c) ?? 0) !== b) continue;
          const [cx, cy, cz] = c.key.split(',').map(Number);
          let above = false, below = false;
          for (let dx = -1; dx <= 1; dx++) {
            for (let dz = -1; dz <= 1; dz++) {
              for (const y of cols[a].get((cx + dx) + ',' + (cz + dz)) || []) {
                if (y > cy) above = true;
                if (y < cy) below = true;
              }
            }
          }
          if (above && below) held++;
        }
        if (held > PHOTO_MAX_INSIDE * size[b]) return null;
      }
    }
    const parts = big.map(() => {
      const label = groups.length;
      groups.push({ cells: [], tris: 0, area: 0, minY: Infinity, maxY: -Infinity, fromFixture: g.fromFixture, fromSplit: true, fromStep: true, fromPhoto: true, photoPart: true });
      return label;
    });
    for (const c of g.cells) {
      const label = parts[owner.get(c) ?? 0];
      const part = groups[label];
      c.label = label;
      part.cells.push(c);
      part.area += c.area;
      part.minY = Math.min(part.minY, c.y);
      part.maxY = Math.max(part.maxY, c.y);
    }
    triVoxel.forEach(keys => {
      for (const id of keys) {
        if (id >= 0 && parts.includes(cells[id].label)) groups[cells[id].label].tris++;
      }
    });
    return parts;
  };

  const kept = [];
  const rejected = [];
  const outlinedShare = g => {
    const votes = new Map();
    let total = 0;
    for (const c of g.cells) {
      total += c.area;
      if (c.photo) for (const [l, a] of c.photo) votes.set(l, (votes.get(l) || 0) + a);
    }
    return total > 0 && votes.size ? Math.max(...votes.values()) / total : 0;
  };
  const isSmallThing = g => {
    if (g.tris < SMALL_MIN_TRIS || g.minY > SMALL_MAX_BOTTOM || g.maxY > SMALL_MAX_TOP) return false;
    const fp = fitFootprint(g.cells.map(c => [c.x, c.z]));
    const w = fp.width + VOXEL, d = fp.depth + VOXEL;
    if (w * d < SMALL_MIN_FOOTPRINT || Math.max(w, d) > 1.0) return false;
    if (!insidePolygon(fp.x, fp.z, poly)) return false;
    if (wallDistance(walls, poly, fp.x, fp.z) > SMALL_WALL_GAP + Math.max(w, d) / 2) return true;
    // by a wall but standing clear of it (barbell plates, a bag against the wall): a bump of the wall touches it
    const clear = g.cells.filter(c => wallDistance(walls, poly, c.x, c.z) > SMALL_CELL_WALL_GAP).length;
    return clear >= SMALL_CLEAR_SHARE * g.cells.length ? 'by a wall' : false;
  };
  const keepSmall = (g, label, extra = false) => {
    const fp = fitFootprint(g.cells.map(c => [c.x, c.z]));
    kept.push({ label, fp, width: fp.width + VOXEL, depth: fp.depth + VOXEL, height: Math.max(SMALL_MIN_HEIGHT, Math.min(ceilingHeight, g.maxY + VOXEL / 2)), tris: g.tris, lying: true, extra });
  };
  const consider = function* (g, label) {
    yield;
    const reject = reason => {
      // Something small left standing on the open floor (shoes, a bag, a toy): a small piece of its own, so the room
      // can be cleared of it too
      const small = reason !== 'outside the room' && isSmallThing(g);
      if (small) return keepSmall(g, label, small === 'by a wall');
      if (g.tris >= LEFTOVER_MIN_TRIS) rejected.push({ label, reason });
    };
    // One object outlined in the photos (most of its surface under one outline) may be smaller than a shape-only piece
    const outlined = photoAt && outlinedShare(g) >= OUTLINED_SHARE;
    const small = outlined ? OUTLINED_SIZE_FACTOR : 1;
    if (g.tris < MIN_TRIANGLES * small || g.area < MIN_SURFACE_M2 * small) return reject('too little surface');
    const fp = fitFootprint(g.cells.map(c => [c.x, c.z]));
    const width = fp.width + VOXEL;
    const depth = fp.depth + VOXEL;
    const height = Math.min(ceilingHeight, g.maxY + VOXEL / 2);
    // Something broad lying on the floor (a blanket, a mattress, a rug, clothes in a heap): low, but a piece of its own
    const lying = height >= LYING_MIN_HEIGHT && g.area >= LYING_MIN_AREA && width * depth >= LYING_MIN_AREA && Math.min(width, depth) >= 0.5;
    if (!lying && (g.maxY - g.minY + VOXEL < MIN_HEIGHT * small || height < MIN_HEIGHT)) return reject('too low');
    if (width * depth * height < MIN_BOX_VOLUME * small || Math.max(width, depth) < MIN_HEIGHT) return reject('too small');
    if (!insidePolygon(fp.x, fp.z, poly)) return reject('outside the room');
    // A thin, tall, wide piece is a window or door frame
    if (Math.min(width, depth) < 0.32 && Math.max(width, depth) > 1.0 && height > 1.8) return reject('frame-like');
    // A long, thin strip is a curtain, a board or a bit of wall, not something to move
    if (Math.min(width, depth) < 0.25 && Math.max(width, depth) > 4 * Math.min(width, depth)) return reject('thin strip');
    if (g.fromFixture && g.minY > FIXTURE_REST_MAX_BOTTOM) return reject('fixture rest off the floor');
    // A pole or pipe on its own
    if (Math.max(width, depth) < 0.3 && Math.min(width, depth) < 0.12 && height > 1.0) return reject('pole or pipe');
    if (!g.fromFixture && height > FIXTURE_HEIGHT && g.area < FIXTURE_MAX_FILL * width * depth * height) {
      for (const part of splitFixture(g)) yield* consider(groups[part], part);
      return;
    }
    if (!g.fromStep) {
      const parts = (!g.fromSplit && splitNecks(g)) || splitSteps(g);
      if (parts) {
        for (const part of parts) yield* consider(groups[part], part);
        return;
      }
    }
    // Up to the ceiling along most of a wall: a window bay or a built-in cupboard
    const builtIn = spansWall(fp, width, depth, poly) || (height > ceilingHeight - BUILT_IN_TOP_GAP && spansWall(fp, width, depth, poly, BUILT_IN_TALL_SPAN));
    // after the shape cuts, so photos only cut what shape could not; not a built-in (photos see a window bay as
    // frame + bench, and the bench would come out as a piece)
    if (!g.fromPhoto && !builtIn) {
      const parts = splitByPhoto(g);
      if (parts) {
        for (const part of parts) yield* consider(groups[part], part);
        return;
      }
    }
    // A tall pipe or frame along the wall joined to a low piece: a few tall columns by the wall over a lower bulk
    if (!g.fromFixture && height > FIXTURE_HEIGHT) {
      const cols = new Map();
      for (const cell of g.cells) {
        const [cx, cy, cz] = cell.key.split(',').map(Number);
        const k = `${cx},${cz}`;
        const col = cols.get(k) || { lo: cy, hi: cy, x: (cx + 0.5) * VOXEL, z: (cz + 0.5) * VOXEL };
        col.lo = Math.min(col.lo, cy);
        col.hi = Math.max(col.hi, cy);
        cols.set(k, col);
      }
      const risers = [...cols.values()].filter(c => (c.hi - c.lo + 1) * VOXEL >= FIXTURE_COLUMN_M && wallDistance(walls, poly, c.x, c.z) < FIXTURE_WALL_M).length;
      if (risers > 0 && risers <= RISER_MAX_COLUMNS && risers < RISER_MAX_SHARE * cols.size) {
        const parts = splitFixture(g);
        if (parts.length) {
          for (const part of parts) yield* consider(groups[part], part);
          return;
        }
      }
    }
    // After the cuts, so a bin beside a window bench still comes out on its own
    if (builtIn) {
      // Take the frame and wall-side columns off first: what stands in front (a bin by a window bench) is still a piece
      if (!g.fromFixture) {
        const parts = splitFixture(g);
        if (parts.length) {
          for (const part of parts) yield* consider(groups[part], part);
          return;
        }
      }
      return reject('built in along a wall');
    }
    kept.push({ label, fp, width, depth, height, tris: g.tris, lying: lying && height < MIN_HEIGHT * 1.5 });
  };
  const firstGroups = groups.length;
  for (let label = 0; label < firstGroups; label++) yield* consider(groups[label], label);
  yield;
  const footprintCols = g => new Set(g.cells.map(c => Math.round(c.x / VOXEL) + ',' + Math.round(c.z / VOXEL)));
  // Two halves of one thing cut apart by shape (a carved cabinet): a long shared face, about the same height, neither
  // outlined as its own object in the photos, and together still one piece's size
  const sideBySide = (ga, gb, ka, kb) => {
    if (ga.photoPart || gb.photoPart) return false;
    if (Math.min(ka.height, kb.height) < JOIN_HEIGHT_RATIO * Math.max(ka.height, kb.height)) return false;
    const keys = new Set(gb.cells.map(c => c.key));
    let faces = 0;
    for (const c of ga.cells) {
      const [cx, cy, cz] = c.key.split(',').map(Number);
      for (const [dx, dy, dz] of FACE_NEIGHBOURS) if (keys.has(`${cx + dx},${cy + dy},${cz + dz}`)) faces++;
    }
    if (faces < JOIN_TOUCH_SHARE * Math.min(ga.cells.length, gb.cells.length)) return false;
    const fp = fitFootprint(ga.cells.concat(gb.cells).map(c => [c.x, c.z]));
    return Math.max(fp.width, fp.depth) + VOXEL <= JOIN_MAX_SIDE;
  };
  for (let merged = true; merged;) {
    merged = false;
    const colSets = kept.map(k => footprintCols(groups[k.label]));
    for (let a = 0; a < kept.length && !merged; a++) {
      for (let b = a + 1; b < kept.length && !merged; b++) {
        const [small, big] = colSets[a].size <= colSets[b].size ? [colSets[a], colSets[b]] : [colSets[b], colSets[a]];
        const stacked = small.size >= MERGE_SIZE_RATIO * big.size;
        // Only surfaces fill cells, so a column next to one of the other piece's counts as shared
        let shared = 0;
        for (const c of small) {
          const [cx, cz] = c.split(',').map(Number);
          let near = false;
          for (let dx = -1; dx <= 1 && !near; dx++) for (let dz = -1; dz <= 1 && !near; dz++) near = big.has((cx + dx) + ',' + (cz + dz));
          if (near) shared++;
        }
        const ga = groups[kept[a].label];
        const gb = groups[kept[b].label];
        if ((!stacked || shared < MERGE_OVERLAP * small.size) && !sideBySide(ga, gb, kept[a], kept[b])) continue;
        const label = groups.length;
        const g = {
          cells: ga.cells.concat(gb.cells),
          tris: ga.tris + gb.tris,
          area: ga.area + gb.area,
          minY: Math.min(ga.minY, gb.minY),
          maxY: Math.max(ga.maxY, gb.maxY),
          fromFixture: ga.fromFixture && gb.fromFixture,
          fromSplit: true,
          fromStep: true,
          fromPhoto: true,
          fromMerge: true
        };
        groups.push(g);
        for (const c of g.cells) c.label = label;
        const fp = fitFootprint(g.cells.map(c => [c.x, c.z]));
        kept[a] = { label, fp, width: fp.width + VOXEL, depth: fp.depth + VOXEL, height: Math.min(ceilingHeight, g.maxY + VOXEL / 2), tris: g.tris };
        kept.splice(b, 1);
        merged = true;
      }
    }
  }
  kept.sort((p, q) => q.tris - p.tris);
  kept.length = Math.min(kept.length, MAX_SCANNED_OBJECTS);
  // Ids from the position, so the same mesh always gives the same ids; things lying on the floor numbered last, so
  // the pieces of rooms saved before they counted keep their ids
  // (things found by the later rules — by a wall, leaning — last of all, so the ids of saved rooms stay)
  kept.sort((p, q) => (p.extra ? 2 : p.lying ? 1 : 0) - (q.extra ? 2 : q.lying ? 1 : 0) || p.fp.x - q.fp.x || p.fp.z - q.fp.z);

  const objects = [];
  const triangles = new Map();
  const labelToId = new Map();
  kept.forEach((k, n) => {
    const id = `scan-${n}-${Math.round(k.fp.x * 100)}-${Math.round(k.fp.z * 100)}`;
    labelToId.set(k.label, id);
    const origin = { x: round2(k.fp.x), z: round2(k.fp.z), rotation: round3(k.fp.rotation) };
    objects.push({
      id,
      kind: 'scanned',
      scanSourceId: id,
      scanOrigin: origin,
      productId: '',
      name: `Scanned item ${n + 1}`,
      color: '#9a9a9a',
      position: { x: origin.x, y: 0, z: origin.z },
      rotation: origin.rotation,
      dimensions: {
        width: round2(Math.max(0.05, k.width)),
        height: round2(Math.max(0.05, k.height)),
        depth: round2(Math.max(0.05, k.depth))
      },
      triangleCount: k.tris
    });
  });

  // Second pass: bits of an item that were not joined to it (legs and wheels near the floor, loose scraps, edges
  // that broke off) go with the nearest piece within 12 cm. Flat floor under a piece is kept apart, so it can be
  // hidden once the piece moves and the plain floor shows instead.
  const pieceOfCell = new Map();
  kept.forEach((k, n) => {
    for (const cell of groups[k.label].cells) pieceOfCell.set(cell.key, n);
  });
  const absorbReach = cellsByDistance(ABSORB_CELLS);
  const nearestOf = new Map();
  const nearestPiece = (x, y, z) => {
    const vx = Math.floor(x / VOXEL);
    const vy = Math.floor(y / VOXEL);
    const vz = Math.floor(z / VOXEL);
    const key = `${vx},${vy},${vz}`;
    let best = nearestOf.get(key);
    if (best === undefined) {
      best = nearestCell(pieceOfCell, absorbReach, vx, vy, vz)?.piece ?? -1;
      nearestOf.set(key, best);
    }
    return best;
  };
  const under = new Map();
  const stats = kept.map(() => ({ own: 0, absorbed: 0, under: 0 }));
  const labelToPiece = new Map(kept.map((k, n) => [k.label, n]));
  const add = (map, id, ci, t) => {
    if (!map.has(id)) map.set(id, new Map());
    const perChunk = map.get(id);
    if (!perChunk.has(ci)) perChunk.set(ci, []);
    perChunk.get(ci).push(t);
  };
  const pieceTris = new Map();
  for (const [ci, chunk] of chunks.entries()) {
    yield;
    const P = chunk.positions;
    const I = chunk.indices;
    const keys = triVoxel[ci];
    for (let t = 0; t < keys.length; t++) {
      if (keys[t] >= 0) {
        if (fixtureCells.has(keys[t])) continue;
        const n = labelToPiece.get(cells[keys[t]].label);
        if (n !== undefined) {
          add(pieceTris, objects[n].id, ci, t);
          stats[n].own++;
          continue;
        }
      }
      const a = I[t * 3];
      const b = I[t * 3 + 1];
      const c = I[t * 3 + 2];
      const x = (P[a * 3] + P[b * 3] + P[c * 3]) / 3;
      const y = (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3;
      const z = (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3;
      if (!Number.isFinite(x + y + z) || y > ceilingY) continue;
      const nrm = triangleNormal(P, a, b, c);
      const isFlat = Math.abs(nrm.ny) > 0.8;
      if (y < UNDER_FLOOR_Y && isFlat) {
        const n = objects.findIndex(o => insideFootprint(o, x, z, 0.02));
        if (n >= 0) {
          add(under, objects[n].id, ci, t);
          stats[n].under++;
        }
        continue;
      }
      // Torn bits left standing inside a piece's footprint go with the floor under it: hidden once the piece moves
      const fringe = () => {
        if (isWallShell(walls, x, z, nrm, ci, t)) return;
        const f = objects.findIndex(o => y < o.dimensions.height + 0.05 && insideFootprint(o, x, z, FRINGE_MARGIN));
        if (f >= 0) {
          add(under, objects[f].id, ci, t);
          stats[f].under++;
        }
      };
      if (y < FLOOR_BAND && isFlat) {
        fringe();
        continue;
      }
      if (isWallShell(walls, x, z, nrm, ci, t)) continue;
      const n = nearestPiece(x, y, z);
      if (n < 0 || y > objects[n].dimensions.height + 0.1) {
        fringe();
        continue;
      }
      add(pieceTris, objects[n].id, ci, t);
      stats[n].absorbed++;
    }
  }
  yield* attachLooseIslands(chunks, objects, walls, ceilingY, pieceTris, under, stats, add);
  yield;
  // Loose bits of a piece (slivers, specks, ragged teeth, scraps above it) are confetti: hidden even with the piece in
  // place, so the room shows the piece clean. They are not wall or floor, so nothing else needs them.
  const loose = new Map();
  const above = dropAbovePiece(chunks, objects, pieceTris, loose, add);
  yield;
  const wallSheets = yield* dropWallSheets(chunks, objects, walls, pieceTris);
  const sheets = yield* dropStretchedSheets(chunks, objects, pieceTris, loose, add);
  const specks = yield* dropPieceSpecks(chunks, objects, pieceTris, loose, add);
  const spikes = yield* trimRaggedEdges(chunks, objects, pieceTris, loose, add);
  yield;
  // Everything else in the space a piece stood in, a little wider, goes too once it moves: scraps of wall and floor
  // it was pressed against. The filled room surfaces show there instead.
  const takenTri = chunks.map(c => new Uint8Array(c.indices.length / 3));
  for (const map of [pieceTris, under, loose]) {
    for (const perChunk of map.values()) for (const [ci, list] of perChunk) for (const t of list) takenTri[ci][t] = 1;
  }
  const shadows = objects.map(o => {
    const org = o.scanOrigin;
    const c = Math.cos(org.rotation);
    const s = Math.sin(org.rotation);
    const hw = o.dimensions.width / 2;
    const hd = o.dimensions.depth / 2;
    const corners = [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]].map(([u, v]) => ({ x: org.x + u * c + v * s, z: org.z - u * s + v * c }));
    return walls.flatMap(w => {
      const d = corners.map(q => (q.x - w.a.x) * w.nx + (q.z - w.a.z) * w.nz - w.offset);
      if (Math.min(...d) > SHADOW_WALL_GAP) return [];
      const along = corners.map(q => (q.x - w.a.x) * w.dx + (q.z - w.a.z) * w.dz);
      return [{ w, u0: Math.min(...along) - MOVED_MARGIN, u1: Math.max(...along) + MOVED_MARGIN }];
    });
  });
  // Floor columns each piece's own cells stand on, widened by NEAR_PIECE_CELLS
  const pieceCols = objects.map(() => new Set());
  kept.forEach((k, n) => {
    for (const cell of groups[k.label].cells) {
      const [cx, , cz] = cell.key.split(',').map(Number);
      for (let dx = -NEAR_PIECE_CELLS; dx <= NEAR_PIECE_CELLS; dx++) for (let dz = -NEAR_PIECE_CELLS; dz <= NEAR_PIECE_CELLS; dz++) pieceCols[n].add(`${cx + dx},${cz + dz}`);
    }
  });
  const nearPieceColumn = (n, x, z) => pieceCols[n].has(`${Math.floor(x / VOXEL)},${Math.floor(z / VOXEL)}`);
  for (const [ci, chunk] of chunks.entries()) {
    yield;
    const P = chunk.positions;
    const I = chunk.indices;
    for (let t = 0; t < I.length / 3; t++) {
      if (takenTri[ci][t]) continue;
      const a = I[t * 3];
      const b = I[t * 3 + 1];
      const c = I[t * 3 + 2];
      const x = (P[a * 3] + P[b * 3] + P[c * 3]) / 3;
      const y = (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3;
      const z = (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3;
      if (!Number.isFinite(x + y + z)) continue;
      // The room's own wall stays where it is (only what stood against it moves); the plain fill would show instead
      const W = chunk.wallIndices;
      if (W) {
        let wallVotes = 0;
        for (const v of [a, b, c]) if (Math.round(W[v]) >= 0) wallVotes++;
        if (wallVotes >= 2) continue;
      }
      if (y >= FLOOR_BAND && isWallShell(walls, x, z, triangleNormal(P, a, b, c), ci, t)) continue;
      const n = objects.findIndex((o, k) => {
        if (y > o.dimensions.height + (o.dimensions.height > MOVED_WALL_TALL ? MOVED_WALL_TOP_MARGIN : MOVED_TOP_MARGIN)) return false;
        // Above the floor, only what stands right by the piece itself: a box holds more than the piece (the chair
        // beside a bed, the pile next to it), and that must stay in the room
        if (y < o.dimensions.height + MOVED_TOP_MARGIN && insideFootprint(o, x, z, MOVED_MARGIN) && (y < FLOOR_BAND || nearPieceColumn(k, x, z))) return true;
        return shadows[k].some(({ w, u0, u1 }) => {
          const along = (x - w.a.x) * w.dx + (z - w.a.z) * w.dz;
          const d = (x - w.a.x) * w.nx + (z - w.a.z) * w.nz - w.offset;
          return along > u0 && along < u1 && d < SHADOW_WALL_GAP && d > -0.3;
        });
      });
      if (n >= 0) {
        add(under, objects[n].id, ci, t);
        stats[n].under++;
      }
    }
  }
  const swept = yield* sweepLeftovers(chunks, objects, walls, ceilingY, pieceOfCell, pieceTris, under, loose, stats, add);
  const toParts = perChunk => [...perChunk].map(([chunk, list]) => ({ chunk, triangles: Uint32Array.from(list) }));
  if (loose.has(ROOM_SCRAPS)) loose.set(ROOM_SCRAPS, toParts(loose.get(ROOM_SCRAPS)));
  for (const o of objects) {
    triangles.set(o.id, toParts(pieceTris.get(o.id) || new Map()));
    if (under.has(o.id)) under.set(o.id, toParts(under.get(o.id)));
    if (loose.has(o.id)) loose.set(o.id, toParts(loose.get(o.id)));
  }
  objects.forEach((o, n) => {
    o.triangleCount = stats[n].own + stats[n].absorbed;
  });

  // What the room still holds that looked like it could be furniture but became no piece, for reports
  const leftovers = rejected
    .filter(r => !kept.some(k => k.label === r.label) && groups[r.label].cells.every(c => c.label === r.label))
    .map(r => {
      const g = groups[r.label];
      const fp = fitFootprint(g.cells.map(c => [c.x, c.z]));
      return { x: round2(fp.x), z: round2(fp.z), width: round2(fp.width + VOXEL), depth: round2(fp.depth + VOXEL), height: round2(g.maxY + VOXEL / 2), tris: g.tris, reason: r.reason };
    })
    .sort((p, q) => q.tris - p.tris);
  return { objects, triangles, under, loose, stats, specks, sheets, spikes, above, wallSheets, leftovers, swept };
}

// Scraps of furniture no piece took (a wardrobe's front frame, bits of a shelf, a cable end): whatever is not wall,
// floor or ceiling and is still left in the room is gathered into connected bits. A bit within SWEEP_REACH of a piece
// goes with that piece (it moves with it and leaves with it); a small bit with no piece near is a loose scrap, hidden
// (under ROOM_SCRAPS in loose). Big things that are no piece stay as they are.
const ROOM_SCRAPS = '__room_scraps__';
const SWEEP_CELL = 0.05;
const SWEEP_REACH_CELLS = 5;   // in VOXEL cells: 30 cm
const SWEEP_SCRAP_MAX_TRIS = 400;
const SWEEP_MAX_TO_PIECE = 2500;
const SWEEP_SCRAP_WALL_GAP = 0.2;   // a bigger connected mass is a part of the room (a window bay, a shelf), not a scrap
const SWEEP_BOWED_WALL = 0.25;
// a pile bigger than SWEEP_MAX_TO_PIECE still goes with a piece when most of it touches the piece and little of it
// stands by a wall (a window bay or a shelf along a wall stays the room's)
const SWEEP_PILE_MAX_TRIS = 9000;
const SWEEP_PILE_TOUCH = 0.5;      // share of its triangles within 2 cells (12 cm) of the piece
const SWEEP_PILE_WALL = 0.35;
const SWEEP_HEAP_MIN_TRIS = 600;   // a heap no piece took becomes a piece: this big,
const SWEEP_HEAP_FOOT = 0.3;       // on the floor,
const SWEEP_HEAP_TOP = 1.0;        // and low (nine tenths of it under this)       // at most this share of its cells within 30 cm of a wall
// wall-marked triangles inside a piece's footprint, this far off every wall and further off it than the piece's middle:
// the piece's front (a wardrobe's frame); its back half is where a bowed wall stands
const SWEEP_FRONT_OFF_WALL = 0.12;
const SWEEP_FRONT_MIN_HEIGHT = 1.5;

function offWall(walls, x, z) {
  let best = Infinity;
  for (const w of walls) {
    const along = (x - w.a.x) * w.dx + (z - w.a.z) * w.dz;
    if (along < -0.2 || along > w.len + 0.2) continue;
    best = Math.min(best, Math.abs((x - w.a.x) * w.nx + (z - w.a.z) * w.nz - w.offset));
  }
  return best;
}

/** The cells within `reach` of one, nearest first (equally near ones in the order of their numbers). */
function cellsByDistance(reach, round = false) {
  const list = [];
  for (let dx = -reach; dx <= reach; dx++) for (let dy = -reach; dy <= reach; dy++) for (let dz = -reach; dz <= reach; dz++) {
    const d = dx * dx + dy * dy + dz * dz;
    if (!round || d <= reach * reach) list.push([dx, dy, dz, d]);
  }
  return list.sort((p, q) => p[3] - q[3]);
}

/** The nearest cell of a piece round a cell: { piece, d } (d: squared, in cells), or null. */
function nearestCell(pieceOfCell, cells, vx, vy, vz) {
  for (const [dx, dy, dz, d] of cells) {
    const piece = pieceOfCell.get(`${vx + dx},${vy + dy},${vz + dz}`);
    if (piece !== undefined) return { piece, d };
  }
  return null;
}

function* sweepLeftovers(chunks, objects, walls, ceilingY, pieceOfCell, pieceTris, under, loose, stats, add) {
  const taken = chunks.map(c => new Uint8Array(c.indices.length / 3));
  for (const map of [pieceTris, under, loose]) {
    for (const perChunk of map.values()) for (const [ci, list] of perChunk) for (const t of list) taken[ci][t] = 1;
  }
  // (only tall pieces have a frame: a wardrobe, a shelf unit)
  const middleOff = objects.map(o => o.dimensions.height < SWEEP_FRONT_MIN_HEIGHT ? Infinity : Math.max(SWEEP_FRONT_OFF_WALL, offWall(walls, o.scanOrigin.x, o.scanOrigin.z)));
  const cellTris = new Map();
  for (const [ci, chunk] of chunks.entries()) {
    yield;
    const P = chunk.positions;
    const I = chunk.indices;
    const W = chunk.wallIndices;
    for (let t = 0; t < I.length / 3; t++) {
      if (taken[ci][t]) continue;
      const a = I[t * 3], b = I[t * 3 + 1], c = I[t * 3 + 2];
      const x = (P[a * 3] + P[b * 3] + P[c * 3]) / 3;
      const y = (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3;
      const z = (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3;
      if (!Number.isFinite(x + y + z)) continue;
      const n = triangleNormal(P, a, b, c);
      if (y < FLOOR_BAND && Math.abs(n.ny) > 0.8) continue;
      if (y > ceilingY - CEILING_BAND) continue;
      const front = objects.some((o, k) => y < o.dimensions.height && insideFootprint(o, x, z, 0.05) && offWall(walls, x, z) > middleOff[k]);
      if (W && !front) {
        let votes = 0;
        for (const v of [a, b, c]) if (Math.round(W[v]) >= 0) votes++;
        if (votes >= 2) continue;
      }
      if (!front && isWallShell(walls, x, z, n, ci, t)) continue;
      // past a wall (a window bay, a doorway's far side): not the room's, left as it is
      if (walls.some(w => {
        const along = (x - w.a.x) * w.dx + (z - w.a.z) * w.dz;
        return along > 0 && along < w.len && (x - w.a.x) * w.nx + (z - w.a.z) * w.nz - w.offset < -0.05;
      })) continue;
      // a bowed wall stands further off its fitted line than WALL_BAND: upright and facing along a wall nearby is wall
      if (Math.abs(n.ny) < 0.35 && walls.some(w => {
        const along = (x - w.a.x) * w.dx + (z - w.a.z) * w.dz;
        const d = (x - w.a.x) * w.nx + (z - w.a.z) * w.nz - w.offset;
        return along > -0.2 && along < w.len + 0.2 && d < SWEEP_BOWED_WALL && Math.abs(n.nx * w.nx + n.nz * w.nz) > 0.8;
      }) && !front) continue;
      const key = `${Math.floor(x / SWEEP_CELL)},${Math.floor(y / SWEEP_CELL)},${Math.floor(z / SWEEP_CELL)}`;
      if (!cellTris.has(key)) cellTris.set(key, { x, y, z, tris: [] });
      cellTris.get(key).tris.push([ci, t]);
    }
  }
  const sweepReach = cellsByDistance(SWEEP_REACH_CELLS, true);
  const seen = new Set();
  const out = { toPiece: 0, hidden: 0, kept: 0, bits: 0, big: [] };
  for (const start of cellTris.keys()) {
    if (seen.has(start)) continue;
    const stack = [start];
    seen.add(start);
    const cells = [];
    while (stack.length) {
      const k = stack.pop();
      cells.push(k);
      const [i, j, l] = k.split(',').map(Number);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const q = `${i + dx},${j + dy},${l + dz}`;
        if (cellTris.has(q) && !seen.has(q)) { seen.add(q); stack.push(q); }
      }
    }
    out.bits++;
    const votes = new Map();
    let count = 0, touching = 0, byWall = 0;
    for (const [i, k] of cells.entries()) {
      if (i % 16 === 0) yield;
      const e = cellTris.get(k);
      count += e.tris.length;
      const vx = Math.floor(e.x / VOXEL), vy = Math.floor(e.y / VOXEL), vz = Math.floor(e.z / VOXEL);
      const { piece: best, d: bestD } = nearestCell(pieceOfCell, sweepReach, vx, vy, vz) || { piece: -1, d: Infinity };
      if (best >= 0) votes.set(best, (votes.get(best) || 0) + e.tris.length);
      if (best >= 0 && bestD <= 4) touching += e.tris.length;
      if (offWall(walls, e.x, e.z) < 0.3) byWall++;
    }
    let piece = -1, most = 0;
    for (const [p, v] of votes) if (v > most) { most = v; piece = p; }
    if (count >= 200) {
      const e0 = cellTris.get(cells[0]);
      out.big.push({ ys: (ys => [ys[0], ys[Math.floor(ys.length * 0.9)]].map(v => Math.round(v * 100) / 100))(cells.map(k => cellTris.get(k).y).sort((p, q) => p - q)), tris: count, touch: Math.round(100 * touching / count), byWall: Math.round(100 * byWall / cells.length), at: [e0.x, e0.y, e0.z].map(v => Math.round(v * 100) / 100), piece: piece >= 0 ? objects[piece]?.id : null });
    }
    const pile = count <= SWEEP_PILE_MAX_TRIS && touching >= SWEEP_PILE_TOUCH * count && byWall <= SWEEP_PILE_WALL * cells.length;
    if (piece >= 0 && objects[piece] && (count <= SWEEP_MAX_TO_PIECE || pile)) {
      for (const k of cells) for (const [ci, t] of cellTris.get(k).tris) add(pieceTris, objects[piece].id, ci, t);
      stats[piece].absorbed += count;
      out.toPiece += count;
    } else if (count >= SWEEP_HEAP_MIN_TRIS && byWall <= SWEEP_PILE_WALL * cells.length && objects.length < MAX_SCANNED_OBJECTS && (() => {
      // a heap on the floor out in the room (clothes next to the bed): a piece of its own, numbered after the others
      const ys = cells.map(k => cellTris.get(k).y).sort((p, q) => p - q);
      return ys[0] < SWEEP_HEAP_FOOT && ys[Math.floor(ys.length * 0.9)] < SWEEP_HEAP_TOP;
    })()) {
      const fp = fitFootprint(cells.map(k => [cellTris.get(k).x, cellTris.get(k).z]));
      const top = Math.max(...cells.map(k => cellTris.get(k).y));
      const id = `scan-${objects.length}-${Math.round(fp.x * 100)}-${Math.round(fp.z * 100)}`;
      const origin = { x: round2(fp.x), z: round2(fp.z), rotation: round3(fp.rotation) };
      objects.push({ id, kind: 'scanned', scanSourceId: id, scanOrigin: origin, productId: '', name: `Scanned item ${objects.length + 1}`, color: '#9a9a9a',
        position: { x: origin.x, y: 0, z: origin.z }, rotation: origin.rotation,
        dimensions: { width: round2(Math.max(0.05, fp.width + SWEEP_CELL)), height: round2(Math.max(0.05, top + SWEEP_CELL)), depth: round2(Math.max(0.05, fp.depth + SWEEP_CELL)) },
        triangleCount: count });
      stats.push({ own: count, absorbed: 0, under: 0 });
      for (const k of cells) for (const [ci, t] of cellTris.get(k).tris) add(pieceTris, id, ci, t);
      out.heaps = (out.heaps || 0) + 1;
    } else if (count <= SWEEP_SCRAP_MAX_TRIS && cells.every(k => {
      // only a scrap standing clear in the room: one against a wall is a bump of that wall (hiding it opens a hole)
      const e = cellTris.get(k);
      return walls.every(w => {
        const along = (e.x - w.a.x) * w.dx + (e.z - w.a.z) * w.dz;
        return along < -0.2 || along > w.len + 0.2 || (e.x - w.a.x) * w.nx + (e.z - w.a.z) * w.nz - w.offset > SWEEP_SCRAP_WALL_GAP;
      });
    })) {
      for (const k of cells) for (const [ci, t] of cellTris.get(k).tris) add(loose, ROOM_SCRAPS, ci, t);
      out.hidden += count;
    } else out.kept += count;
  }
  return out;
}

/** Solves the n x n system A x = b (row-major arrays) by Gaussian elimination; null when singular. */
function solveLinear(A, b, n) {
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

/** Where the photo of a chunk was taken from, fitted from its vertices and their texture coordinates (DLT). */
export function chunkCameraCentre(chunk) {
  const P = chunk.positions;
  const U = chunk.uvs;
  const n = P.length / 3;
  if (!U || n < 30) return null;
  const step = Math.max(1, Math.floor(n / 600));
  const ids = [];
  for (let v = 0; v < n; v += step) if (Number.isFinite(P[v * 3] + P[v * 3 + 1] + P[v * 3 + 2] + U[v * 2] + U[v * 2 + 1])) ids.push(v);
  if (ids.length < 12) return null;
  const mu = [0, 1, 2].map(k => ids.reduce((a, v) => a + P[v * 3 + k], 0) / ids.length);
  const sc = Math.SQRT2 / (ids.reduce((a, v) => a + Math.hypot(P[v * 3] - mu[0], P[v * 3 + 1] - mu[1], P[v * 3 + 2] - mu[2]), 0) / ids.length || 1);
  const AtA = Array.from({ length: 11 }, () => new Array(11).fill(0));
  const Atb = new Array(11).fill(0);
  // (half of it: the other half is the same mirrored)
  const addRow = (row, rhs) => {
    for (let i = 0; i < 11; i++) {
      const at = row[i];
      if (!at) continue;
      Atb[i] += at * rhs;
      const line = AtA[i];
      for (let j = i; j < 11; j++) if (row[j]) line[j] += at * row[j];
    }
  };
  for (const v of ids) {
    const X = (P[v * 3] - mu[0]) * sc;
    const Y = (P[v * 3 + 1] - mu[1]) * sc;
    const Z = (P[v * 3 + 2] - mu[2]) * sc;
    const u = U[v * 2];
    const w = U[v * 2 + 1];
    addRow([X, Y, Z, 1, 0, 0, 0, 0, -u * X, -u * Y, -u * Z], u);
    addRow([0, 0, 0, 0, X, Y, Z, 1, -w * X, -w * Y, -w * Z], w);
  }
  for (let i = 1; i < 11; i++) for (let j = 0; j < i; j++) AtA[i][j] = AtA[j][i];
  const p = solveLinear(AtA, Atb, 11);
  if (!p) return null;
  const c = solveLinear([[p[0], p[1], p[2]], [p[4], p[5], p[6]], [p[8], p[9], p[10]]], [-p[3], -p[7], -1], 3);
  if (!c || !c.every(Number.isFinite)) return null;
  return { x: c[0] / sc + mu[0], y: c[1] / sc + mu[1], z: c[2] / sc + mu[2] };
}

/** A tall flat sheet of a piece standing close to a wall and parallel to it (a door leaf, a curtain, a bulge of the
 * wall itself): it is the room's, not the piece's. Left in the room as it was. Returns how many triangles went. */
function* dropWallSheets(chunks, objects, walls, pieceTris) {
  let dropped = 0;
  for (const o of objects) {
    yield;
    const perChunk = pieceTris.get(o.id);
    if (!perChunk) continue;
    // sheets: wall index and 4 cm offset band -> triangles, area, height span
    const bins = new Map();
    for (const [ci, list] of perChunk) {
      const P = chunks[ci].positions;
      const I = chunks[ci].indices;
      for (const t of list) {
        const a = I[t * 3], b = I[t * 3 + 1], c = I[t * 3 + 2];
        const n = triangleNormal(P, a, b, c);
        if (Math.abs(n.ny) > 0.3) continue;
        const x = (P[a * 3] + P[b * 3] + P[c * 3]) / 3;
        const y = (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3;
        const z = (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3;
        walls.forEach((w, wi) => {
          if (Math.abs(n.nx * w.nx + n.nz * w.nz) < 0.9) return;
          const d = (x - w.a.x) * w.nx + (z - w.a.z) * w.nz - w.offset;
          if (d < -0.1 || d > WALL_SHEET_GAP) return;
          const key = `${wi},${Math.floor(d / 0.04)}`;
          let bin = bins.get(key);
          if (!bin) bins.set(key, bin = { tris: [], area: 0, lo: Infinity, hi: -Infinity });
          bin.tris.push([ci, t]); bin.area += n.area; bin.lo = Math.min(bin.lo, y); bin.hi = Math.max(bin.hi, y);
        });
      }
    }
    const drop = new Set();
    for (const [key, bin] of bins) {
      // a band and its neighbours together: a sheet a few cm thick
      const [wi, k] = key.split(',').map(Number);
      const near = [k - 1, k, k + 1].map(j => bins.get(`${wi},${j}`)).filter(Boolean);
      const area = near.reduce((s, q) => s + q.area, 0);
      const span = Math.max(...near.map(q => q.hi)) - Math.min(...near.map(q => q.lo));
      if (area >= WALL_SHEET_AREA && span >= WALL_SHEET_SPAN) for (const q of bin.tris) drop.add(q[0] + ':' + q[1]);
    }
    if (!drop.size) continue;
    for (const [ci, list] of perChunk) {
      const keep = list.filter(t => !drop.has(ci + ':' + t));
      dropped += list.length - keep.length;
      perChunk.set(ci, keep);
    }
  }
  return dropped;
}

/** Bits joined to a piece from above its own top (a curtain hem, a cable over a low bin): not part of it.
 * Returns how many triangles went. */
function dropAbovePiece(chunks, objects, pieceTris, loose, add) {
  let dropped = 0;
  for (const o of objects) {
    const perChunk = pieceTris.get(o.id);
    if (!perChunk) continue;
    const top = o.dimensions.height + ABOVE_PIECE_MARGIN;
    for (const [ci, list] of perChunk) {
      const P = chunks[ci].positions;
      const I = chunks[ci].indices;
      const keep = [];
      for (const t of list) {
        const y = Math.min(P[I[t * 3] * 3 + 1], P[I[t * 3 + 1] * 3 + 1], P[I[t * 3 + 2] * 3 + 1]);
        if (y > top) { add(loose, o.id, ci, t); dropped++; } else keep.push(t);
      }
      perChunk.set(ci, keep);
    }
  }
  return dropped;
}

function* dropStretchedSheets(chunks, objects, pieceTris, under, add) {
  const centres = new Map();
  let dropped = 0;
  for (const o of objects) {
    const perChunk = pieceTris.get(o.id);
    if (!perChunk) continue;
    for (const [ci, list] of perChunk) {
      yield;
      if (!centres.has(ci)) centres.set(ci, chunkCameraCentre(chunks[ci]));
      const P = chunks[ci].positions;
      const I = chunks[ci].indices;
      const keep = [];
      for (const t of list) {
        const a = I[t * 3];
        const b = I[t * 3 + 1];
        const c = I[t * 3 + 2];
        const e = Math.max(...[[a, b], [b, c], [c, a]].map(([p, q]) => (P[p * 3] - P[q * 3]) ** 2 + (P[p * 3 + 1] - P[q * 3 + 1]) ** 2 + (P[p * 3 + 2] - P[q * 3 + 2]) ** 2));
        const nrm = triangleNormal(P, a, b, c);
        const sliver = e > STRETCH_MIN_EDGE ** 2 && e / Math.max(1e-10, 2 * nrm.area) > STRETCH_ASPECT;
        let grazing = false;
        const cam = centres.get(ci);
        if (cam) {
          const dx = cam.x - (P[a * 3] + P[b * 3] + P[c * 3]) / 3;
          const dy = cam.y - (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3;
          const dz = cam.z - (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3;
          grazing = Math.abs(nrm.nx * dx + nrm.ny * dy + nrm.nz * dz) < GRAZING_COS * Math.hypot(dx, dy, dz);
        }
        if (sliver || grazing) { add(under, o.id, ci, t); dropped++; }
        else keep.push(t);
      }
      perChunk.set(ci, keep);
    }
  }
  return dropped;
}

/** Loose specks of a piece (clumps of a few triangles not joined to the rest of it): spikes and torn scraps that float
 * around it once it moves. They stay behind, hidden with the floor under it. Returns how many triangles went. */
function* dropPieceSpecks(chunks, objects, pieceTris, under, add) {
  let dropped = 0;
  for (const o of objects) {
    yield;
    const perChunk = pieceTris.get(o.id);
    if (!perChunk) continue;
    const cellOf = new Map();
    const items = [];
    for (const [ci, list] of perChunk) {
      const P = chunks[ci].positions;
      const I = chunks[ci].indices;
      for (const t of list) {
        const a = I[t * 3], b = I[t * 3 + 1], c = I[t * 3 + 2];
        const key = `${Math.floor((P[a * 3] + P[b * 3] + P[c * 3]) / 3 / SPECK_CELL)},${Math.floor((P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3 / SPECK_CELL)},${Math.floor((P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3 / SPECK_CELL)}`;
        if (!cellOf.has(key)) cellOf.set(key, []);
        cellOf.get(key).push(items.length);
        items.push([ci, t]);
      }
    }
    const seen = new Set();
    const drop = new Set();
    for (const start of cellOf.keys()) {
      if (seen.has(start)) continue;
      seen.add(start);
      const stack = [start];
      const comp = [];
      while (stack.length) {
        const key = stack.pop();
        comp.push(...cellOf.get(key));
        const [i, j, k] = key.split(',').map(Number);
        for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (let dk = -1; dk <= 1; dk++) {
          const nk = `${i + di},${j + dj},${k + dk}`;
          if (!seen.has(nk) && cellOf.has(nk)) { seen.add(nk); stack.push(nk); }
        }
      }
      if (comp.length < SPECK_MAX_TRIS && comp.length < SPECK_MAX_SHARE * items.length) for (const q of comp) drop.add(q);
    }
    if (!drop.size) continue;
    const keepBy = new Map();
    items.forEach(([ci, t], q) => {
      if (drop.has(q)) { add(under, o.id, ci, t); dropped++; return; }
      if (!keepBy.has(ci)) keepBy.set(ci, []);
      keepBy.get(ci).push(t);
    });
    for (const ci of perChunk.keys()) perChunk.set(ci, keepBy.get(ci) || []);
  }
  return dropped;
}

/** The ragged edge of a piece's surface: teeth of triangles that touch the rest of it by one edge or less (two or three
 * of their edges are open). Peeled off in a few passes, so the edge runs smoother; they stay behind, hidden. Vertices
 * are matched by position, since a surface continues across chunks (photos). Returns how many triangles went. */
function* trimRaggedEdges(chunks, objects, pieceTris, under, add) {
  let dropped = 0;
  const vkey = (P, v) => `${Math.round(P[v * 3] * 500)},${Math.round(P[v * 3 + 1] * 500)},${Math.round(P[v * 3 + 2] * 500)}`;
  for (const o of objects) {
    yield;
    const perChunk = pieceTris.get(o.id);
    if (!perChunk) continue;
    const tris = [];
    for (const [ci, list] of perChunk) {
      const P = chunks[ci].positions;
      const I = chunks[ci].indices;
      for (const t of list) tris.push({ ci, t, k: [vkey(P, I[t * 3]), vkey(P, I[t * 3 + 1]), vkey(P, I[t * 3 + 2])], alive: true });
    }
    if (tris.length < 200) continue;
    const ekey = (a, b) => (a < b ? a + '|' + b : b + '|' + a);
    const edgeCount = new Map();
    for (const tr of tris) for (let e = 0; e < 3; e++) {
      const k = ekey(tr.k[e], tr.k[(e + 1) % 3]);
      edgeCount.set(k, (edgeCount.get(k) || 0) + 1);
    }
    let removed = 0;
    for (let pass = 0; pass < RAGGED_PASSES; pass++) {
      yield;
      const peel = [];
      for (const tr of tris) {
        if (!tr.alive) continue;
        let open = 0;
        for (let e = 0; e < 3; e++) if (edgeCount.get(ekey(tr.k[e], tr.k[(e + 1) % 3])) === 1) open++;
        if (open >= 2) peel.push(tr);
      }
      if (!peel.length || removed + peel.length > RAGGED_MAX_SHARE * tris.length) break;
      for (const tr of peel) {
        tr.alive = false;
        removed++;
        for (let e = 0; e < 3; e++) {
          const k = ekey(tr.k[e], tr.k[(e + 1) % 3]);
          edgeCount.set(k, edgeCount.get(k) - 1);
        }
      }
    }
    if (!removed) continue;
    const keepBy = new Map();
    for (const tr of tris) {
      if (!tr.alive) { add(under, o.id, tr.ci, tr.t); continue; }
      if (!keepBy.has(tr.ci)) keepBy.set(tr.ci, []);
      keepBy.get(tr.ci).push(tr.t);
    }
    for (const ci of perChunk.keys()) perChunk.set(ci, keepBy.get(ci) || []);
    dropped += removed;
  }
  return dropped;
}

/** Furniture bits no piece took, in small connected clumps: a clump lying (nearly) all within reach of one piece joins
 * it, so moving the piece does not leave a shoe, a chair leg or a scrap on top of it behind. */
function* attachLooseIslands(chunks, objects, walls, ceilingY, pieceTris, under, stats, add) {
  const taken = chunks.map(c => new Uint8Array(c.indices.length / 3));
  for (const map of [pieceTris, under]) {
    for (const perChunk of map.values()) for (const [ci, list] of perChunk) for (const t of list) taken[ci][t] = 1;
  }
  const cellTris = new Map();
  const centre = new Map();
  for (const [ci, chunk] of chunks.entries()) {
    yield;
    const P = chunk.positions;
    const I = chunk.indices;
    const W = chunk.wallIndices;
    for (let t = 0; t < I.length / 3; t++) {
      if (taken[ci][t]) continue;
      const a = I[t * 3];
      const b = I[t * 3 + 1];
      const c = I[t * 3 + 2];
      if (W && !(W[a] < -0.5 && W[a] > -1.5)) continue;
      const x = (P[a * 3] + P[b * 3] + P[c * 3]) / 3;
      const y = (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3;
      const z = (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3;
      if (!Number.isFinite(x + y + z) || y > ceilingY || y < FLOOR_BAND) continue;
      if (isWallShell(walls, x, z, triangleNormal(P, a, b, c), ci, t)) continue;
      const key = `${Math.floor(x / ISLAND_CELL)},${Math.floor(y / ISLAND_CELL)},${Math.floor(z / ISLAND_CELL)}`;
      if (!cellTris.has(key)) cellTris.set(key, []);
      cellTris.get(key).push(ci, t);
      centre.set(`${ci}:${t}`, [x, y, z]);
    }
  }
  yield;
  const seen = new Set();
  for (const start of cellTris.keys()) {
    if (seen.has(start)) continue;
    seen.add(start);
    const stack = [start];
    const tris = [];
    while (stack.length) {
      const key = stack.pop();
      tris.push(...cellTris.get(key));
      if (tris.length > ISLAND_MAX_TRIS * 2) continue;
      const [i, j, k] = key.split(',').map(Number);
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (let dk = -1; dk <= 1; dk++) {
        const nk = `${i + di},${j + dj},${k + dk}`;
        if (!seen.has(nk) && cellTris.has(nk)) {
          seen.add(nk);
          stack.push(nk);
        }
      }
    }
    const count = tris.length / 2;
    if (count > ISLAND_MAX_TRIS) continue;
    const votes = new Array(objects.length).fill(0);
    for (let q = 0; q < tris.length; q += 2) {
      const [x, y, z] = centre.get(`${tris[q]}:${tris[q + 1]}`);
      objects.forEach((o, n) => {
        if (y < o.dimensions.height + ISLAND_ABOVE && insideFootprint(o, x, z, ISLAND_REACH)) votes[n]++;
      });
    }
    const best = votes.indexOf(Math.max(...votes));
    // only when one piece clearly owns the clump: between two pieces it stays put
    const rival = votes.some((v, n) => n !== best && v >= count * 0.3);
    if (best < 0 || votes[best] < count * ISLAND_SHARE || rival) continue;
    for (let q = 0; q < tris.length; q += 2) add(pieceTris, objects[best].id, tris[q], tris[q + 1]);
    stats[best].absorbed += count;
  }
}

/** Distance to the nearest wall where it was really scanned, or to the outline. */
function wallDistance(walls, poly, x, z) {
  let best = edgeDistance(x, z, poly);
  for (const w of walls) {
    const along = (x - w.a.x) * w.dx + (z - w.a.z) * w.dz;
    if (along < -0.2 || along > w.len + 0.2) continue;
    best = Math.min(best, Math.abs((x - w.a.x) * w.nx + (z - w.a.z) * w.nz - w.offset));
  }
  return best;
}

function isWallShell(walls, x, z, n, ci = -1, t = -1) {
  if (ci >= 0 && walls.standing?.[ci]?.[t]) return true;
  for (const w of walls) {
    const along = (x - w.a.x) * w.dx + (z - w.a.z) * w.dz;
    if (along < -0.2 || along > w.len + 0.2) continue;
    const d = (x - w.a.x) * w.nx + (z - w.a.z) * w.nz - w.offset;
    // Behind the scanned wall, or the wall itself
    if (d < -OUTSIDE_MARGIN && d > -0.6) return true;
    if (d < WALL_BAND && d > -0.6 && Math.abs(n.ny) < 0.5 && Math.abs(n.nx * w.nx + n.nz * w.nz) > 0.7) return true;
  }
  return false;
}

/** Soft contact shadow under a moved piece: RGBA pixels (shadow strength in every channel, for an alphaMap) of an n x n texture covering the piece's
 * footprint plus `margin` on each side. Darkest under the piece, fading to nothing at the margin, so the plain floor a
 * piece is moved onto doesn't look like it floats, and the torn bottom edge reads as shadow. */
export const CONTACT_SHADOW_MARGIN = 0.14;
export function contactShadowPixels(n, width, depth, margin = CONTACT_SHADOW_MARGIN, strength = 0.65) {
  const px = new Uint8Array(n * n * 4);
  const W = width / 2 + margin;
  const D = depth / 2 + margin;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const u = ((i + 0.5) / n * 2 - 1) * W;
      const v = ((j + 0.5) / n * 2 - 1) * D;
      const dx = Math.max(0, Math.abs(u) - width / 2);
      const dz = Math.max(0, Math.abs(v) - depth / 2);
      const t = Math.min(1, Math.hypot(dx, dz) / margin);
      const fade = 1 - t * t * (3 - 2 * t);
      const a = Math.round(255 * strength * fade);
      const o = (j * n + i) * 4;
      px[o] = px[o + 1] = px[o + 2] = px[o + 3] = a;
    }
  }
  return px;
}

function insideFootprint(item, x, z, margin) {
  const o = item.scanOrigin;
  const c = Math.cos(o.rotation);
  const s = Math.sin(o.rotation);
  const u = (x - o.x) * c - (z - o.z) * s;
  const v = (x - o.x) * s + (z - o.z) * c;
  return Math.abs(u) <= item.dimensions.width / 2 + margin && Math.abs(v) <= item.dimensions.depth / 2 + margin;
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

function round3(v) {
  return Math.round(v * 1000) / 1000;
}

/**
 * Sides of a scanned piece that stood against a wall, where the camera could not see. Each side is given in the
 * piece's own frame (rotation scanOrigin.rotation): axis 'x' is its width, 'z' its depth, sign +1 or -1.
 */
export function wallFacingSides(item, polygon, maxGap = 0.25) {
  const origin = item.scanOrigin || { x: item.position.x, z: item.position.z, rotation: item.rotation };
  const c = Math.cos(origin.rotation);
  const s = Math.sin(origin.rotation);
  const { width, depth } = item.dimensions;
  const sides = [
    { axis: 'x', sign: 1, x: origin.x + (c * width) / 2, z: origin.z - (s * width) / 2 },
    { axis: 'x', sign: -1, x: origin.x - (c * width) / 2, z: origin.z + (s * width) / 2 },
    { axis: 'z', sign: 1, x: origin.x + (s * depth) / 2, z: origin.z + (c * depth) / 2 },
    { axis: 'z', sign: -1, x: origin.x - (s * depth) / 2, z: origin.z - (c * depth) / 2 }
  ];
  return sides
    .filter(side => edgeDistance(side.x, side.z, polygon) <= maxGap || !insidePolygon(side.x, side.z, polygon))
    .map(({ axis, sign }) => ({ axis, sign }));
}

/** True once a piece no longer stands where it was scanned. */
const BACK_TO_WALL_REACH = 1.0;
const BACK_TO_WALL_GAP = 0.01;

/**
 * A scanned piece was only seen from the room side: the sides it had against a wall were never scanned. Wherever it
 * is moved, it turns so its main unseen side faces the nearest wall again, and if it is within reach of that wall it
 * goes flush against it. Pieces that stood free (no side against a wall) are returned unchanged.
 * @returns {{ position: {x:number,y:number,z:number}, rotation: number }}
 */
export function keepBackToWall(item, polygon) {
  const unchanged = { position: item.position, rotation: item.rotation };
  if (!item.scanOrigin || !Array.isArray(polygon) || polygon.length < 3) return unchanged;
  const sides = wallFacingSides(item, polygon);
  if (!sides.length) return unchanged;
  // the longest unseen side is the back
  const back = sides.reduce((best, side) => {
    const len = side.axis === 'x' ? item.dimensions.depth : item.dimensions.width;
    return len > best.len ? { side, len } : best;
  }, { side: sides[0], len: -1 }).side;
  const { x, z } = item.position;
  let best = null;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const L2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / L2));
    const fx = a.x + t * dx;
    const fz = a.z + t * dz;
    const d = Math.hypot(x - fx, z - fz);
    if (!best || d < best.d) best = { d, fx, fz, dx, dz, L: Math.sqrt(L2) };
  }
  // outward normal of that wall: the side of it away from the room
  let nx = best.dz / best.L;
  let nz = -best.dx / best.L;
  const mid = { x: best.fx - nx * 0.05, z: best.fz - nz * 0.05 };
  if (!insidePolygon(mid.x, mid.z, polygon)) { nx = -nx; nz = -nz; }
  const sg = back.sign;
  // local +x points along (cos r, -sin r) in the world, local +z along (sin r, cos r)
  const rotation = back.axis === 'x' ? Math.atan2(-sg * nz, sg * nx) : Math.atan2(sg * nx, sg * nz);
  const half = back.axis === 'x' ? item.dimensions.width / 2 : item.dimensions.depth / 2;
  if (best.d > BACK_TO_WALL_REACH + half) return { position: item.position, rotation };
  return {
    position: { ...item.position, x: best.fx - nx * (half + BACK_TO_WALL_GAP), z: best.fz - nz * (half + BACK_TO_WALL_GAP) },
    rotation
  };
}

export function isMovedFromScan(item) {
  const o = item.scanOrigin;
  if (!o) return false;
  return Math.hypot(item.position.x - o.x, item.position.z - o.z) > 0.03 || Math.abs(item.rotation - o.rotation) > 0.02;
}

/** Small things lying close together (a barbell's plates) are handled as one: */
const JOINED_MAX_HEIGHT = 0.5;
const JOINED_MAX_SIDE = 0.7;
const JOINED_GAP = 0.2;

/** Distance between the footprints two pieces had in the scan, 0 when they overlap. */
function scannedGap(a, b) {
  const corners = item => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => {
    const { x, z, rotation } = item.scanOrigin;
    const hw = u * item.dimensions.width / 2;
    const hd = v * item.dimensions.depth / 2;
    return { x: x + hw * Math.cos(rotation) + hd * Math.sin(rotation), z: z - hw * Math.sin(rotation) + hd * Math.cos(rotation) };
  });
  const [ca, cb] = [corners(a), corners(b)];
  let best = Infinity;
  for (const [from, to] of [[ca, cb], [cb, ca]]) {
    if (from.some(p => insidePolygon(p.x, p.z, to))) return 0;
    for (const p of from) best = Math.min(best, edgeDistance(p.x, p.z, to));
  }
  return best;
}

/** Narrower than this, what the cloud cut off a piece ("<its id>-b") is no chair: */
const OWN_MIN_SIDE = 0.35;
/** Whether one of two pieces is a mere slice of the other: the side of a tower of drawers, the pillows of a bed. */
const oneThing = (a, b) => [[a, b], [b, a]].some(([slice, whole]) => !!whole.scanSourceId && slice.scanSourceId === `${whole.scanSourceId}-b`
  && Math.min(slice.dimensions.width, slice.dimensions.depth) < OWN_MIN_SIDE);

/**
 * The other small pieces that lay with this one in the scan (each within JOINED_GAP of the next), and the slices cut off
 * it, that have not been moved apart from it since. They keep their own ids: only moves and turns are shared, so saved rooms and the cloud's
 * patches stay as they are.
 * @param pose where the piece stood before the change, when `item` already has it
 */
export function joinedPieces(item, items, pose = item) {
  if (!item.scanOrigin) return [];
  const small = o => o.dimensions.height <= JOINED_MAX_HEIGHT && Math.max(o.dimensions.width, o.dimensions.depth) <= JOINED_MAX_SIDE;
  const together = (a, b) => oneThing(a, b) || (small(a) && small(b) && scannedGap(a, b) <= JOINED_GAP);
  const turn = pose.rotation - item.scanOrigin.rotation;
  const still = items.filter(o => {
    if (o.id === item.id || !o.scanOrigin) return false;
    const at = carried({ position: o.scanOrigin, rotation: o.scanOrigin.rotation }, { position: item.scanOrigin, rotation: 0 }, { position: pose.position, rotation: turn });
    return Math.hypot(at.x - o.position.x, at.z - o.position.z) < 0.03 && Math.abs(at.rotation - o.rotation) < 0.02;
  });
  const joined = [item];
  for (let i = 0; i < joined.length; i++) {
    for (const o of still) if (!joined.includes(o) && together(joined[i], o)) joined.push(o);
  }
  return joined.slice(1);
}

/** The slices in `items` that were cut off `item` and still stand with it: they leave the room and come back together. */
export const slicesOf = (item, items) => joinedPieces(item, items).filter(o => oneThing(o, item));

/** Where something lands when it goes along with a piece that went from one pose to another. */
export function carried(thing, from, to) {
  const turn = to.rotation - from.rotation;
  const dx = thing.position.x - from.position.x;
  const dz = thing.position.z - from.position.z;
  return {
    x: to.position.x + dx * Math.cos(turn) + dz * Math.sin(turn),
    z: to.position.z - dx * Math.sin(turn) + dz * Math.cos(turn),
    rotation: thing.rotation + turn
  };
}

/**
 * After `item` was moved or turned from `before`, takes the pieces joined to it along. Should one of them end up past a
 * wall, they are all slid back in together. Changes `items` in place.
 */
export function carryJoined(items, item, before, polygon) {
  const joined = joinedPieces(item, items, before);
  for (const o of joined) {
    const at = carried(o, before, item);
    o.position = { ...o.position, x: at.x, z: at.z };
    o.rotation = at.rotation;
  }
  if (!joined.length) return;
  for (let pass = 0; pass < 4; pass++) {
    const out = joined.find(o => !insidePolygon(o.position.x, o.position.z, polygon));
    if (!out) return;
    let best = null;
    polygon.forEach((a, i) => {
      const b = polygon[(i + 1) % polygon.length];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const t = Math.max(0, Math.min(1, ((out.position.x - a.x) * dx + (out.position.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
      const x = a.x + t * dx - out.position.x;
      const z = a.z + t * dz - out.position.z;
      if (!best || Math.hypot(x, z) < best.d) best = { x, z, d: Math.hypot(x, z) };
    });
    const k = 1 + 0.1 / Math.max(best.d, 1e-6); // 10 cm inside the wall
    for (const o of [item, ...joined]) o.position = { ...o.position, x: o.position.x + best.x * k, z: o.position.z + best.z * k };
  }
}

/** A triangle this long for its area (longest edge squared over twice the area) is a sliver. */
const SHARD_ASPECT = 10;
const SHARD_PASSES = 3;
/** Loose bits smaller than this many triangles and this area are dropped. */
const SHARD_ISLAND_TRIS = 40;
const SHARD_ISLAND_M2 = 0.02;

const BULGE_CELL_M = 0.1;
const BULGE_OUT_M = 0.008;
const BULGE_NEAR_M = 0.25;
const BULGE_PEEL = 3;
// further out than this off the wall is not the wall swelling (a bed post, a shelf left in the room's scan)
const BULGE_MAX_M = 0.045;
// the wall's own depth there is taken as at most this far out from its fitted plane (a cell that is all swelling)
const BULGE_DEPTH_MAX_M = 0.01;
// a piece's outline is a box round it: its back may stand this much further out than the box says
const BULGE_BACK_SLACK_M = 0.03;

/** The same work a few steps at a time, so that taps are answered in between. Undefined once `stopped()`. */
export async function inSlices(steps, stopped) {
  for (;;) {
    const until = Date.now() + SLICE_MS;
    do {
      const { done, value } = steps.next();
      if (done) return value;
    } while (Date.now() < until);
    await new Promise(resolve => setTimeout(resolve, 0));
    if (stopped?.()) return undefined;
  }
}
const SLICE_MS = 24;

/** Runs work written in steps (a generator) to its end: for who cannot wait for it to be done bit by bit. */
export function finish(steps) {
  for (;;) {
    const { done, value } = steps.next();
    if (done) return value;
  }
}

// What the cuts below ask of every triangle again and again, worked out once per scan: they run each time a piece leaves
// its spot, while a finger is dragging it. Kept with the chunk list, and made again if a chunk's triangles were replaced.
const keptPerScan = new WeakMap();
function keptFor(chunks, name, also, make) {
  let kept = keptPerScan.get(chunks);
  if (!kept || kept.of.length !== chunks.length || kept.of.some((I, ci) => I !== chunks[ci].indices)) keptPerScan.set(chunks, (kept = { of: chunks.map(c => c.indices) }));
  if (!kept[name] || kept[name].also !== also) kept[name] = { also, value: make() };
  return kept[name].value;
}
/** One number per corner spot (2 mm), over all chunks: { of: Int32Array per chunk, count } */
const cornerSpots = chunks => keptFor(chunks, 'spots', null, () => {
  const ids = new Map();
  const of = chunks.map(c => {
    const P = c.positions, out = new Int32Array(P.length / 3);
    for (let v = 0; v < out.length; v++) {
      // (as one whole number: rooms are far smaller than the 130 m this holds)
      const key = ((Math.round(P[v * 3] * 500) + 65536) * 131072 + Math.round(P[v * 3 + 1] * 500) + 65536) * 131072 + Math.round(P[v * 3 + 2] * 500) + 65536;
      let k = ids.get(key);
      if (k === undefined) ids.set(key, (k = ids.size));
      out[v] = k;
    }
    return out;
  });
  return { of, count: ids.size };
});

const PLACE_M = 0.1;
/**
 * The scan's triangles numbered over all chunks (`first[ci] + t`): each one's chunk, corner spots and middle, the
 * triangles at every corner spot, and which triangles and corners stand on each PLACE_M square of the floor plan.
 * With it a question about one piece's spot looks at that spot, not at the whole room.
 */
const scanMap = chunks => keptFor(chunks, 'map', null, () => {
  const { of: spots, count } = cornerSpots(chunks);
  const first = new Int32Array(chunks.length + 1), firstV = new Int32Array(chunks.length + 1);
  chunks.forEach((c, ci) => {
    first[ci + 1] = first[ci] + c.indices.length / 3;
    firstV[ci + 1] = firstV[ci] + c.positions.length / 3;
  });
  const total = first[chunks.length], corners = firstV[chunks.length];
  const chunkOf = new Uint16Array(total), corner = new Int32Array(total * 3), mid = new Float64Array(total * 3);
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  chunks.forEach((c, ci) => {
    const P = c.positions, I = c.indices, V = spots[ci];
    chunkOf.fill(ci, first[ci], first[ci + 1]);
    for (let t = 0, o = first[ci] * 3; t < I.length; t += 3, o += 3) {
      const a = I[t], b = I[t + 1], e = I[t + 2];
      corner[o] = V[a];
      corner[o + 1] = V[b];
      corner[o + 2] = V[e];
      for (let k = 0; k < 3; k++) mid[o + k] = (P[a * 3 + k] + P[b * 3 + k] + P[e * 3 + k]) / 3;
    }
    for (let v = 0; v < P.length; v += 3) {
      if (P[v] < minX) minX = P[v];
      if (P[v] > maxX) maxX = P[v];
      if (P[v + 2] < minZ) minZ = P[v + 2];
      if (P[v + 2] > maxZ) maxZ = P[v + 2];
    }
  });
  // (each triangle once per spot, also one with two corners at the same spot)
  const start = new Int32Array(count + 1);
  const twice = (o, k) => (k > 0 && corner[o + k] === corner[o]) || (k > 1 && corner[o + k] === corner[o + 1]);
  for (let o = 0; o < corner.length; o += 3) for (let k = 0; k < 3; k++) if (!twice(o, k)) start[corner[o + k] + 1]++;
  for (let i = 0; i < count; i++) start[i + 1] += start[i];
  const list = new Int32Array(start[count]), fill = start.slice(0, count);
  for (let o = 0; o < corner.length; o += 3) for (let k = 0; k < 3; k++) if (!twice(o, k)) list[fill[corner[o + k]]++] = o / 3;
  const nx = total ? Math.floor((maxX - minX) / PLACE_M) + 1 : 1, nz = total ? Math.floor((maxZ - minZ) / PLACE_M) + 1 : 1;
  const square = (x, z) => Math.floor((z - minZ) / PLACE_M) * nx + Math.floor((x - minX) / PLACE_M);
  const sorted = (n, where) => {
    const from = new Int32Array(nx * nz + 1), at = new Int32Array(n);
    for (let i = 0; i < n; i++) from[(at[i] = where(i)) + 1]++;
    for (let i = 0; i < nx * nz; i++) from[i + 1] += from[i];
    const items = new Int32Array(n), next = from.slice(0, nx * nz);
    for (let i = 0; i < n; i++) items[next[at[i]]++] = i;
    return { from, items };
  };
  const byMid = sorted(total, n => square(mid[n * 3], mid[n * 3 + 2]));
  const places = new Int32Array(corners), height = new Float32Array(corners);
  chunks.forEach((c, ci) => {
    const P = c.positions;
    for (let v = 0, n = firstV[ci]; v < P.length; v += 3, n++) {
      places[n] = square(P[v], P[v + 2]);
      height[n] = P[v + 1];
    }
  });
  const byCorner = sorted(corners, v => places[v]);
  /** The squares under a box of the floor plan, each given to `visit`. */
  const squares = (x0, z0, x1, z1, visit) => {
    const i1 = Math.min(nx - 1, Math.floor((x1 - minX) / PLACE_M)), j1 = Math.min(nz - 1, Math.floor((z1 - minZ) / PLACE_M));
    for (let j = Math.max(0, Math.floor((z0 - minZ) / PLACE_M)); j <= j1; j++) for (let i = Math.max(0, Math.floor((x0 - minX) / PLACE_M)); i <= i1; i++) visit(j * nx + i);
  };
  return { first, firstV, total, chunkOf, corner, mid, start, list, byMid, byCorner, height, squares, places: nx * nz };
});
/** Per-chunk marks (or null) as one list, by the numbers of `scanMap`. */
function flatMarks(map, marks) {
  const out = new Uint8Array(map.total);
  marks.forEach((m, ci) => { if (m) out.set(m, map.first[ci]); });
  return out;
}
/** The triangles whose middle is in one of `boxes` (turned boxes on the floor plan: x, z, c, s, hw, hd, up to `top`). */
function trianglesIn(map, boxes) {
  const seen = new Uint8Array(map.places), out = [];
  for (const b of boxes) {
    const rx = b.hw * Math.abs(b.c) + b.hd * Math.abs(b.s), rz = b.hw * Math.abs(b.s) + b.hd * Math.abs(b.c);
    map.squares(b.x - rx, b.z - rz, b.x + rx, b.z + rz, q => {
      if (seen[q]) return;
      seen[q] = 1;
      for (let i = map.byMid.from[q]; i < map.byMid.from[q + 1]; i++) out.push(map.byMid.items[i]);
    });
  }
  return Int32Array.from(out).sort();
}
/** Numbers of `scanMap` as [{ chunk, triangles }] */
function partsOf(map, numbers) {
  const by = new Map();
  for (const n of numbers) {
    const ci = map.chunkOf[n];
    if (!by.has(ci)) by.set(ci, []);
    by.get(ci).push(n - map.first[ci]);
  }
  return [...by].map(([chunk, l]) => ({ chunk, triangles: Uint32Array.from(l) }));
}

/** The fitted walls, and for each triangle (`scanMap`'s numbers) how it stands to its nearest wall (wall -1: to none) */
const againstWalls = (chunks, polygon) => keptFor(chunks, 'walls', polygon, () => {
  const walls = fitWalls(chunks, polygon);
  const map = scanMap(chunks), { mid, total } = map;
  const wall = new Int8Array(total).fill(-1), facing = new Float64Array(total), up = new Float64Array(total), along = new Float64Array(total), out = new Float64Array(total);
  chunks.forEach((c, ci) => {
    const P = c.positions, I = c.indices;
    for (let t = 0, n = map.first[ci]; n < map.first[ci + 1]; t += 3, n++) {
      const x = mid[n * 3], z = mid[n * 3 + 2];
      let best = -1, bestD = Infinity;
      for (let i = 0; i < walls.length; i++) {
        const w = walls[i], s = (x - w.a.x) * w.dx + (z - w.a.z) * w.dz;
        if (s < -0.1 || s > w.len + 0.1) continue;
        const d = (x - w.a.x) * w.nx + (z - w.a.z) * w.nz - w.offset;
        if (d > -0.3 && d < 0.8 && Math.abs(d) < Math.abs(bestD)) { best = i; bestD = d; }
      }
      if (best < 0) continue;
      const w = walls[best], m = triangleNormal(P, I[t], I[t + 1], I[t + 2]);
      wall[n] = best;
      facing[n] = Math.abs(m.nx * w.nx + m.nz * w.nz);
      up[n] = Math.abs(m.ny);
      along[n] = (x - w.a.x) * w.dx + (z - w.a.z) * w.dz;
      out[n] = bestD;
    }
  });
  // the wall-facing surface in each cell of each wall (along, up), nearest the wall first
  const cells = walls.map(() => new Map());
  for (let n = 0; n < total; n++) {
    if (wall[n] < 0 || up[n] > 0.3 || facing[n] < 0.85 || out[n] > 0.3) continue;
    const key = Math.floor(along[n] / BULGE_CELL_M) * 1000 + Math.floor(mid[n * 3 + 1] / BULGE_CELL_M);
    const l = cells[wall[n]].get(key);
    if (l) l.push(n);
    else cells[wall[n]].set(key, [n]);
  }
  for (const at of cells) for (const l of at.values()) l.sort((p, q) => out[p] - out[q]);
  return { walls, map, wall, facing, along, out, cells, beside: null };
});

/** What `wallBulges` asks of the whole scan, worked out ahead in steps. */
export function* wallBulgesAhead(chunks, polygon) {
  yield;
  cornerSpots(chunks);
  yield;
  scanMap(chunks);
  yield;
  againstWalls(chunks, polygon);
}

const COVER_CELL_M = 0.04;
// per wall, the cells (along, up) the wall fill covers: (wall, along, y) -> covered
function wallCover(walls, fill) {
  const grids = walls.map(() => new Set());
  const P = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const tris of fill) {
    for (let o = 0; o + 9 <= tris.length; o += 9) {
      for (let k = 0; k < 9; k++) P[k] = tris[o + k];
      const ux = P[3] - P[0], uy = P[4] - P[1], uz = P[5] - P[2], vx = P[6] - P[0], vy = P[7] - P[1], vz = P[8] - P[2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-12 || Math.abs(ny / len) > 0.3) continue;
      const cx = (P[0] + P[3] + P[6]) / 3, cz = (P[2] + P[5] + P[8]) / 3;
      let wi = -1;
      walls.forEach((w, i) => {
        if (wi >= 0 || Math.abs((nx * w.nx + nz * w.nz) / len) < 0.8) return;
        const along = (cx - w.a.x) * w.dx + (cz - w.a.z) * w.dz;
        if (along < -0.2 || along > w.len + 0.2) return;
        if (Math.abs((cx - w.a.x) * w.nx + (cz - w.a.z) * w.nz - w.offset) < 0.25) wi = i;
      });
      if (wi < 0) continue;
      const w = walls[wi];
      const steps = Math.max(1, Math.ceil(Math.max(Math.hypot(ux, uy, uz), Math.hypot(vx, vy, vz)) / (COVER_CELL_M / 2)));
      for (let i = 0; i <= steps; i++) for (let j = 0; i + j <= steps; j++) {
        const x = P[0] + (ux * i + vx * j) / steps, y = P[1] + (uy * i + vy * j) / steps, z = P[2] + (uz * i + vz * j) / steps;
        grids[wi].add(Math.floor(((x - w.a.x) * w.dx + (z - w.a.z) * w.dz) / COVER_CELL_M) * 10000 + Math.floor(y / COVER_CELL_M));
      }
    }
  }
  return (i, along, y) => grids[i].has(Math.floor(along / COVER_CELL_M) * 10000 + Math.floor(y / COVER_CELL_M));
}

/**
 * Wall that swells out into the furniture standing against it: where the scan could not see between a piece and the
 * wall, its surface runs from the wall into the piece in a sheet of stretched triangles. Each wall's own depth is
 * found in 10 cm cells (the plain flat wall round it), and what stands out more than 3 cm in front of it, beside or
 * behind a piece, is that swelling. Pieces' own triangles are never taken (only what is still drawn as room).
 * With the wall fill given, only what has fill behind it goes (else the room behind shows through the gap).
 * @param {Array<Uint8Array|null>} hidden triangles already hidden, per chunk
 * @param {Array<{scanOrigin: {x: number, z: number, rotation: number}, dimensions: {width: number, depth: number, height: number}}>} pieces
 * @param {Float32Array[]|null} [fill] the wall fill drawn behind the scan, as triangle lists in room coordinates
 * @returns {Array<{chunk: number, triangles: Uint32Array}>}
 */
export function wallBulges(chunks, floorPolygon, hidden, pieces, fill = null) {
  if (!pieces.length || !floorPolygon?.length) return [];
  const stands = againstWalls(chunks, floorPolygon);
  const { walls, map, wall, facing, along, out, cells } = stands;
  const { mid, corner, start, list, chunkOf, first } = map;
  const covered = fill ? keptFor(chunks, 'cover', fill, () => wallCover(walls, fill)) : () => true;
  const boxes = pieces.map(({ scanOrigin: o, dimensions: d }) => ({ x: o.x, z: o.z, c: Math.cos(o.rotation || 0), s: Math.sin(o.rotation || 0), w: d.width / 2, d: d.depth / 2, hw: d.width / 2 + BULGE_NEAR_M, hd: d.depth / 2 + BULGE_NEAR_M, top: d.height + BULGE_NEAR_M }));
  // the triangles beside or behind the pieces, no further in front of their wall than the swelling may reach there: to
  // the back of the piece standing there (anything inside a piece's outline may be part of it: a bed post the cut left
  // in the room's scan). Kept: the pieces' spots stay the same whatever is moved
  const besideKey = JSON.stringify(boxes);
  if (stands.beside?.key !== besideKey) {
    const at = [], reach = [];
    for (const n of trianglesIn(map, boxes)) {
      const i = wall[n], x = mid[n * 3], y = mid[n * 3 + 1], z = mid[n * 3 + 2];
      if (i < 0 || y < 0.02) continue;
      const w = walls[i];
      let r = -Infinity;
      for (const b of boxes) {
        const dx = x - b.x, dz = z - b.z;
        if (!(y < b.top && Math.abs(dx * b.c - dz * b.s) < b.hw && Math.abs(dx * b.s + dz * b.c) < b.hd)) continue;
        const centre = (b.x - w.a.x) * w.nx + (b.z - w.a.z) * w.nz - w.offset;
        const half = b.w * Math.abs(w.nx * b.c - w.nz * b.s) + b.d * Math.abs(w.nx * b.s + w.nz * b.c);
        r = Math.max(r, centre - half + BULGE_BACK_SLACK_M);
      }
      if (out[n] > r) continue;
      at.push(n);
      reach.push(r);
    }
    stands.beside = { key: besideKey, at, reach };
  }
  const { at: beside, reach } = stands.beside;
  const off = flatMarks(map, hidden);
  const was = off.slice();
  // each wall's depth per cell: the middle of the wall-facing surface that shows there
  const depth = walls.map(() => new Map());
  const cellDepth = (i, key) => {
    let v = depth[i].get(key);
    if (v !== undefined) return v;
    const l = cells[i].get(key);
    let shown = 0;
    if (l) for (const n of l) if (!was[n]) shown++;
    v = null;
    if (shown) {
      let left = Math.floor(shown * 0.3);
      for (const n of l) if (!was[n] && left-- === 0) { v = out[n]; break; }
    }
    depth[i].set(key, v);
    return v;
  };
  // a cell with no flat wall of its own (all of it swollen): the nearest cell along the wall at that height that has one
  const depths = walls.map(() => new Map());
  const wallDepth = n => {
    const i = wall[n], a = Math.floor(along[n] / BULGE_CELL_M), h = Math.floor(mid[n * 3 + 1] / BULGE_CELL_M), key = a * 1000 + h;
    let found = depths[i].get(key);
    if (found !== undefined) return found;
    found = 0;
    look: for (let r = 0; r <= 6; r++) {
      for (const da of r ? [-r, r] : [0]) for (const dh of [0, -1, 1]) {
        const v = cellDepth(i, (a + da) * 1000 + h + dh);
        if (v !== null) { found = Math.min(v, BULGE_DEPTH_MAX_M); break look; }
      }
    }
    depths[i].set(key, found);
    return found;
  };
  const gone = [];
  // the wall's torn edge round the piece (spikes in the piece's colours where the scan of the wall ran out): peeled
  // BULGE_PEEL layers deep, the wall fill shows there
  // (and lying along the wall: a post or a leg standing there has sides across it)
  const zone = [];
  beside.forEach((n, q) => {
    if (was[n]) return;
    const y = mid[n * 3 + 1], raw = out[n], d = raw - wallDepth(n);
    if (d > BULGE_MAX_M || !covered(wall[n], along[n], y)) return;
    if (d >= BULGE_OUT_M) {
      const ci = chunkOf[n], I = chunks[ci].indices, W = chunks[ci].wallIndices, o = (n - first[ci]) * 3;
      let floorish = 0;
      if (W) for (let k = 0; k < 3; k++) if (Math.round(W[I[o + k]]) === -2) floorish++;
      if (floorish < 2) {
        off[n] = 1;
        gone.push(n);
        return;
      }
    }
    if (y > 0.02 && facing[n] >= 0.7 && raw < reach[q] && d < BULGE_MAX_M) zone.push(n);
  });
  // an edge only one shown triangle of the whole room uses is torn
  const torn = (p, q) => {
    let uses = 0;
    for (let j = start[p]; j < start[p + 1]; j++) {
      const o = list[j] * 3;
      if (off[list[j]]) continue;
      for (let k = 0; k < 3; k++) {
        const a = corner[o + k], b = corner[o + (k === 2 ? 0 : k + 1)];
        if (((a === p && b === q) || (a === q && b === p)) && ++uses > 1) return false;
      }
    }
    return uses === 1;
  };
  const inZone = new Uint8Array(map.total);
  for (const n of zone) inZone[n] = 1;
  let look = zone;
  for (let pass = 0; pass < BULGE_PEEL; pass++) {
    const peel = look.filter(n => {
      const o = n * 3;
      return torn(corner[o], corner[o + 1]) || torn(corner[o + 1], corner[o + 2]) || torn(corner[o + 2], corner[o]);
    });
    for (const n of peel) {
      off[n] = 1;
      gone.push(n);
    }
    // (only beside what was just peeled is anything newly torn)
    const next = new Set();
    for (const n of peel) for (let k = 0; k < 3; k++) for (let j = start[corner[n * 3 + k]]; j < start[corner[n * 3 + k] + 1]; j++) if (inZone[list[j]] && !off[list[j]]) next.add(list[j]);
    look = [...next];
  }
  // and the scraps of wall left between the swelling (small islands, often in the piece's colours)
  const inSpot = inSpots(pieces, BULGE_NEAR_M);
  const islands = islandsOf(map, off);
  for (const n of zone) {
    if (off[n]) continue;
    const ci = chunkOf[n];
    if (chunks[ci].wallIndices?.[n - first[ci]] !== -2 && inSpot(mid[n * 3], mid[n * 3 + 1], mid[n * 3 + 2]) && islands.small(n)) gone.push(n);
  }
  return partsOf(map, gone);
}

const STRAY_MAX_TRIANGLES = 40;
const STRAY_WALL_TRIANGLES = 200; // (some 20 x 20 cm)
const STRAY_MARGIN_M = 0.1;
const STRAY_GAP_M = 0.015;
/** Loose scraps (looseScraps): smaller than this, and reaching higher than this. */
const SCRAP_M2 = 0.02;
const SCRAP_LOW_M = 0.06;

/**
 * Bits of a moved piece the cut left behind: small loose islands of the scan (a few dozen triangles at most, joined to
 * nothing else that still shows) within the spot each moved piece stood on. Once the piece has gone they float in the
 * air in front of the hole fill. Islands are found across chunks (corners joined at the same spot, 2 mm), so a wall
 * bit that only looks loose in its own photo's chunk stays. The scanned floor is never taken.
 * keepFlush false: flush islands go too (round a piece standing against a wall, whose wall fill shows behind them).
 * onWall(x, z), with that: larger ones go as well where they lie against a wall all over, and nearly all in the spots.
 * @param {Array<Uint8Array|null>} hidden triangles already hidden, per chunk
 * @param {Array<{scanOrigin: {x: number, z: number, rotation: number}, dimensions: {width: number, depth: number, height: number}}>} spots
 * @returns {Array<{chunk: number, triangles: Uint32Array}>}
 */
export function strayBits(chunks, hidden, spots, { margin = STRAY_MARGIN_M, keepFlush = true, onWall = null } = {}) {
  if (!spots.length) return [];
  const map = scanMap(chunks), { mid, chunkOf, first, firstV, start, list, byCorner } = map;
  const inSpot = inSpots(spots, margin);
  const off = flatMarks(map, hidden);
  const islands = islandsOf(map, off, onWall ? STRAY_WALL_TRIANGLES : STRAY_MAX_TRIANGLES);
  // the bits of small islands in the spots (islands over everything that still shows, joined by corners at the same spot)
  const loose = new Map();
  for (const n of trianglesIn(map, inSpot.boxes)) {
    const ci = chunkOf[n];
    if (off[n] || chunks[ci].wallIndices?.[n - first[ci]] === -2 || !inSpot(mid[n * 3], mid[n * 3 + 1], mid[n * 3 + 2]) || !islands.small(n)) continue;
    const it = islands.of(n);
    if (loose.has(it)) loose.get(it).push(n);
    else loose.set(it, [n]);
  }
  for (const [it, tris] of loose) {
    if (it.length <= STRAY_MAX_TRIANGLES) continue;
    if (tris.length >= it.length * 0.8 && it.every(n => onWall(mid[n * 3], mid[n * 3 + 2]))) loose.set(it, it);
    else loose.delete(it);
  }
  if (!keepFlush) return partsOf(map, [...loose.values()].flat());
  // a small island flush with a bigger surface is a bit of that wall the cut split off (the hole fill behind it may
  // still carry the piece's colour): it stays. Only islands with no bigger surface within STRAY_GAP_M float.
  const cell = v => Math.floor(v / STRAY_GAP_M) + 8192;
  const at = (i, j, k) => (i * 16384 + j) * 16384 + k;
  const cornersOf = n => {
    const ci = chunkOf[n], P = chunks[ci].positions, I = chunks[ci].indices, o = (n - first[ci]) * 3;
    return [0, 1, 2].map(k => [P[I[o + k] * 3], P[I[o + k] * 3 + 1], P[I[o + k] * 3 + 2]]);
  };
  // cells the islands touch, or lie next to, with the bigger surfaces' corners in them
  const near = new Map();
  const squares = new Map(); // (each with the heights asked about there)
  for (const tris of loose.values()) for (const n of tris) for (const [px, py, pz] of cornersOf(n)) {
    const x = cell(px), y = cell(py), z = cell(pz);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) { const key = at(x + a, y + b, z + c); if (!near.has(key)) near.set(key, []); }
    map.squares(px - 2 * STRAY_GAP_M, pz - 2 * STRAY_GAP_M, px + 2 * STRAY_GAP_M, pz + 2 * STRAY_GAP_M, q => {
      const h = squares.get(q);
      if (!h) squares.set(q, [py, py]);
      else if (py < h[0]) h[0] = py;
      else if (py > h[1]) h[1] = py;
    });
  }
  /** Whether corner `v` of chunk `ci` is on a bigger surface that shows. */
  const { of: spotOf } = cornerSpots(chunks);
  const onSurface = (ci, v) => {
    const s = spotOf[ci][v], I = chunks[ci].indices;
    for (let j = start[s]; j < start[s + 1]; j++) {
      const n = list[j], o = (n - first[ci]) * 3;
      if (off[n] || chunkOf[n] !== ci || (I[o] !== v && I[o + 1] !== v && I[o + 2] !== v)) continue;
      if (!islands.small(n)) return true;
    }
    return false;
  };
  for (const [q, [low, high]] of squares) for (let i = byCorner.from[q]; i < byCorner.from[q + 1]; i++) {
    const y = map.height[byCorner.items[i]];
    if (y < low - 2 * STRAY_GAP_M || y > high + 2 * STRAY_GAP_M) continue;
    const ci = islands.chunkOfCorner(byCorner.items[i], firstV), v = byCorner.items[i] - firstV[ci], P = chunks[ci].positions;
    const l = near.get(at(cell(P[v * 3]), cell(P[v * 3 + 1]), cell(P[v * 3 + 2])));
    if (l && inSpot(P[v * 3], Math.max(0.04, P[v * 3 + 1]), P[v * 3 + 2]) && onSurface(ci, v)) l.push(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]);
  }
  const touches = ([x, y, z]) => {
    const cx = cell(x), cy = cell(y), cz = cell(z);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
      const l = near.get(at(cx + i, cy + j, cz + k));
      if (!l) continue;
      for (let q = 0; q < l.length; q += 3) if ((l[q] - x) ** 2 + (l[q + 1] - y) ** 2 + (l[q + 2] - z) ** 2 < STRAY_GAP_M * STRAY_GAP_M) return true;
    }
    return false;
  };
  return partsOf(map, [...loose.values()].filter(tris => !tris.some(n => cornersOf(n).some(touches))).flat());
}

const SCRAP_NEAR_M = 0.35;
const SCRAP_AREA_M2 = 0.004; // (some 6 x 6 cm)
const STRING_AREA_M2 = 0.03;
const STRING_FILLS = 0.2;
const SCRAP_FLOOR_M = 0.08;
/**
 * Scraps of furniture on the walls beside it: small bits of the scan, or stringy ones (the outline a piece left there),
 * that still show before the walls' clean flat pictures. With the piece in place they are its torn edge, without it dirt.
 * @param {Array<Uint8Array|null>} hidden triangles that do not show, per chunk: cut away, or part of a flat picture
 * @param pieces everything the scan knows as furniture, as scanned
 * @param onWall(x, z): whether a place is at a wall
 * @returns {Array<{chunk: number, triangles: Uint32Array}>}
 */
export function wallScraps(chunks, hidden, pieces, onWall) {
  return scraps(chunks, hidden, inSpots(pieces, SCRAP_NEAR_M), (x, y, z) => onWall(x, z));
}

/**
 * The same on the floor where `pieces` stood that have gone: crumbs of their lower edge. What lies all in such a spot may
 * be as large as strayBits': a scan sees little else there. `hidden`: the floor too, which is no scrap.
 */
export function floorScraps(chunks, hidden, pieces) {
  return scraps(chunks, hidden, inSpots(pieces, STRAY_MARGIN_M, -Infinity), (x, y) => y < SCRAP_FLOOR_M, inSpots(pieces, 0, -Infinity));
}

function scraps(chunks, hidden, beside, there, under = null) {
  const map = scanMap(chunks), { mid, chunkOf, first } = map;
  const off = flatMarks(map, hidden);
  const islands = islandsOf(map, off, STRAY_WALL_TRIANGLES);
  const seen = new Set(), out = [];
  for (const n of trianglesIn(map, beside.boxes)) {
    if (off[n] || !beside(mid[n * 3], mid[n * 3 + 1], mid[n * 3 + 2]) || !there(mid[n * 3], mid[n * 3 + 1], mid[n * 3 + 2]) || !islands.small(n)) continue;
    const island = islands.of(n);
    if (seen.has(island)) continue;
    seen.add(island);
    const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
    let area = 0;
    for (const m of island) {
      const { positions: P, indices: I } = chunks[chunkOf[m]], o = (m - first[chunkOf[m]]) * 3;
      area += triangleNormal(P, I[o], I[o + 1], I[o + 2]).area;
      for (let k = 0; k < 3; k++) {
        low[k] = Math.min(low[k], mid[m * 3 + k]);
        high[k] = Math.max(high[k], mid[m * 3 + k]);
      }
    }
    const long2 = (high[0] - low[0]) ** 2 + (high[1] - low[1]) ** 2 + (high[2] - low[2]) ** 2;
    const within = under && island.length <= STRAY_MAX_TRIANGLES && island.every(m => under(mid[m * 3], mid[m * 3 + 1], mid[m * 3 + 2]));
    if (!within && area > SCRAP_AREA_M2 && (area > STRING_AREA_M2 || area > long2 * STRING_FILLS)) continue;
    if (island.every(m => there(mid[m * 3], mid[m * 3 + 1], mid[m * 3 + 2]))) out.push(...island);
  }
  return partsOf(map, out);
}

/** Whether a point is in one of the spots pieces stood on (`margin` more all round), over the floor. */
function inSpots(spots, margin, low = 0.03) {
  const boxes = spots.map(({ scanOrigin: o, dimensions: d }) => ({ x: o.x, z: o.z, c: Math.cos(o.rotation || 0), s: Math.sin(o.rotation || 0), hw: d.width / 2 + margin, hd: d.depth / 2 + margin, top: d.height + margin }));
  const inSpot = (x, y, z) => {
    if (!(y > low)) return false;
    for (const b of boxes) {
      const dx = x - b.x, dz = z - b.z;
      if (y < b.top && Math.abs(dx * b.c - dz * b.s) < b.hw && Math.abs(dx * b.s + dz * b.c) < b.hd) return true;
    }
    return false;
  };
  inSpot.boxes = boxes;
  return inSpot;
}

/** Islands of the triangles that show (`off`: those that do not), by `scanMap`'s numbers: looked at only as far as asked. */
function islandsOf(map, off, most = STRAY_MAX_TRIANGLES) {
  const { corner, start, list } = map;
  const SMALL = 1, BIG = 2, OPEN = 3;
  const state = new Uint8Array(map.total);
  const of = new Map();
  /** No more than `most` triangles in `n`'s island. */
  const small = n => {
    if (state[n]) return state[n] === SMALL;
    const island = [n];
    state[n] = OPEN;
    let big = false;
    for (let i = 0; i < island.length && !big; i++) {
      for (let k = 0; k < 3 && !big; k++) {
        const s = corner[island[i] * 3 + k];
        for (let j = start[s]; j < start[s + 1]; j++) {
          const m = list[j];
          if (off[m] || state[m] === OPEN) continue;
          if (state[m] === BIG || island.length === most) {
            big = true;
            break;
          }
          state[m] = OPEN;
          island.push(m);
        }
      }
    }
    for (const m of island) {
      state[m] = big ? BIG : SMALL;
      if (!big) of.set(m, island);
    }
    return !big;
  };
  const chunkOfCorner = (v, firstV) => {
    let lo = 0, hi = firstV.length - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (firstV[m] <= v) lo = m;
      else hi = m;
    }
    return lo;
  };
  return { small, of: n => of.get(n), chunkOfCorner };
}

/**
 * Loose scraps of the room's own surface: small islands joined to nothing else that still shows, once the furniture has
 * been cut out (they float as dark or pale triangles in front of the walls). Lying on the floor they stay.
 * @param {Array<Uint8Array|null>} hidden triangles already hidden, per chunk
 * @returns {Array<{chunk: number, triangles: Uint32Array}>}
 */
export function looseScraps(chunks, hidden) {
  const { of: spot, count } = cornerSpots(chunks);
  const up = Int32Array.from({ length: count }, (_, v) => v);
  const root = v => { while (up[v] !== v) v = up[v] = up[up[v]]; return v; };
  const each = visit => chunks.forEach((c, ci) => {
    for (let t = 0; t < c.indices.length / 3; t++) if (!hidden[ci]?.[t]) visit(c, ci, t);
  });
  each((c, ci, t) => {
    const I = c.indices, V = spot[ci], r = root(V[I[t * 3]]);
    up[root(V[I[t * 3 + 1]])] = r;
    up[root(V[I[t * 3 + 2]])] = r;
  });
  const area = new Float32Array(count), top = new Float32Array(count).fill(-1);
  each((c, ci, t) => {
    const I = c.indices, P = c.positions, r = root(spot[ci][I[t * 3]]);
    area[r] += triangleNormal(P, I[t * 3], I[t * 3 + 1], I[t * 3 + 2]).area;
    top[r] = Math.max(top[r], P[I[t * 3] * 3 + 1], P[I[t * 3 + 1] * 3 + 1], P[I[t * 3 + 2] * 3 + 1]);
  });
  const out = chunks.map(() => []);
  each((c, ci, t) => { const r = root(spot[ci][c.indices[t * 3]]); if (area[r] < SCRAP_M2 && top[r] > SCRAP_LOW_M) out[ci].push(t); });
  return out.map((l, chunk) => ({ chunk, triangles: Uint32Array.from(l) })).filter(p => p.triangles.length);
}

/**
 * Takes the torn fringe off the scan: slivers along the edge of a hole (peeled a few layers deep) and small loose
 * bits floating on their own. Changes `chunk.indices` in place, so call it before anything numbers the triangles.
 * @returns {number} triangles removed
 */
export function trimScanShards(chunks) {
  return finish(trimScanShardsSteps(chunks));
}

/** The same a little at a time (see segmentScanObjectsSteps). */
export function* trimScanShardsSteps(chunks) {
  const ids = new Map();
  const vid = (P, v) => {
    const key = `${Math.round(P[v * 3] * 500)},${Math.round(P[v * 3 + 1] * 500)},${Math.round(P[v * 3 + 2] * 500)}`;
    let id = ids.get(key);
    if (id === undefined) { id = ids.size; ids.set(key, id); }
    return id;
  };
  const tris = [];
  for (const [ci, chunk] of chunks.entries()) {
    yield;
    const P = chunk.positions;
    const I = chunk.indices;
    for (let t = 0; t < I.length / 3; t++) {
      const a = I[t * 3];
      const b = I[t * 3 + 1];
      const c = I[t * 3 + 2];
      const e = [[a, b], [b, c], [c, a]].map(([p, q]) => (P[p * 3] - P[q * 3]) ** 2 + (P[p * 3 + 1] - P[q * 3 + 1]) ** 2 + (P[p * 3 + 2] - P[q * 3 + 2]) ** 2);
      const area = triangleNormal(P, a, b, c).area;
      const v = [vid(P, a), vid(P, b), vid(P, c)];
      tris.push({ ci, t, v, area, sliver: Math.max(...e) / Math.max(1e-10, 2 * area) > SHARD_ASPECT, gone: false });
    }
  }
  const edgeKey = (p, q) => (p < q ? p * 4194304 + q : q * 4194304 + p);
  const edgeCount = new Map();
  const edgesOf = tri => [edgeKey(tri.v[0], tri.v[1]), edgeKey(tri.v[1], tri.v[2]), edgeKey(tri.v[2], tri.v[0])];
  for (const [i, tri] of tris.entries()) {
    if (i % 2048 === 0) yield;
    for (const k of edgesOf(tri)) edgeCount.set(k, (edgeCount.get(k) || 0) + 1);
  }
  // Slivers on a hole's edge, a few layers in
  for (let pass = 0; pass < SHARD_PASSES; pass++) {
    yield;
    const peel = tris.filter(tri => !tri.gone && tri.sliver && edgesOf(tri).some(k => edgeCount.get(k) === 1));
    for (const tri of peel) {
      tri.gone = true;
      for (const k of edgesOf(tri)) edgeCount.set(k, edgeCount.get(k) - 1);
    }
  }
  // Loose bits
  const parent = new Int32Array(tris.length).map((_, i) => i);
  const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const firstOnEdge = new Map();
  for (const [i, tri] of tris.entries()) {
    if (i % 2048 === 0) yield;
    if (tri.gone) continue;
    for (const k of edgesOf(tri)) {
      const j = firstOnEdge.get(k);
      if (j === undefined) firstOnEdge.set(k, i);
      else parent[find(i)] = find(j);
    }
  }
  const size = new Map();
  tris.forEach((tri, i) => {
    if (tri.gone) return;
    const r = find(i);
    const s = size.get(r) || { n: 0, area: 0 };
    s.n++;
    s.area += tri.area;
    size.set(r, s);
  });
  yield;
  tris.forEach((tri, i) => {
    if (tri.gone) return;
    const s = size.get(find(i));
    if (s.n < SHARD_ISLAND_TRIS && s.area < SHARD_ISLAND_M2) tri.gone = true;
  });
  yield;
  // (all at once at the end: a room whose loading was stopped half way keeps its triangles)
  let removed = 0;
  const keep = chunks.map(() => []);
  for (const tri of tris) {
    if (tri.gone) { removed++; continue; }
    const I = chunks[tri.ci].indices;
    keep[tri.ci].push(I[tri.t * 3], I[tri.t * 3 + 1], I[tri.t * 3 + 2]);
  }
  chunks.forEach((chunk, ci) => {
    chunk.indices = new chunk.indices.constructor(keep[ci]);
  });
  return removed;
}

/**
 * Where walls meet the ceiling the scan ends in a saw-tooth of wall and ceiling bits. With filled room surfaces behind
 * the scan, take off the room's own wall triangles in the top CEILING_FRINGE_M and ceiling bits hanging lower than
 * that; the filled wall and ceiling show there instead. Furniture is left alone.
 * @returns {number} triangles removed
 */
export function trimCeilingFringe(chunks, ceilingHeight) {
  const top = ceilingHeight - CEILING_FRINGE_M;
  let removed = 0;
  for (const chunk of chunks) {
    const P = chunk.positions;
    const W = chunk.wallIndices;
    const I = chunk.indices;
    const keep = [];
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t];
      const b = I[t + 1];
      const c = I[t + 2];
      const room = [a, b, c].every(v => {
        const w = W ? Math.round(W[v]) : 0;
        return w >= 0 || w === -2;
      });
      if (room) {
        const n = triangleNormal(P, a, b, c);
        const ys = [P[a * 3 + 1], P[b * 3 + 1], P[c * 3 + 1]];
        const flat = Math.abs(n.ny) > 0.7;
        const nearCeiling = (ys[0] + ys[1] + ys[2]) / 3 > ceilingHeight - 0.4;
        if ((!flat && Math.max(...ys) > top) || (flat && nearCeiling && Math.min(...ys) < top)) {
          removed++;
          continue;
        }
      }
      keep.push(a, b, c);
    }
    chunk.indices = new I.constructor(keep);
  }
  return removed;
}

/**
 * For soft edges where the scanned walls, floor and ceiling stop: per vertex, 0 on the open edge of the mesh, 0.5 one
 * step in, 1 elsewhere. Chunks need `wallIndices` (furniture vertices stay at 1).
 * @returns {Float32Array[]} one array per chunk
 */
const EDGE_FADE_RINGS = 4;

export function scanEdgeFade(chunks) {
  const ids = new Map();
  const vids = chunks.map(chunk => {
    const P = chunk.positions;
    const out = new Int32Array(P.length / 3);
    for (let v = 0; v < out.length; v++) {
      const key = `${Math.round(P[v * 3] * 500)},${Math.round(P[v * 3 + 1] * 500)},${Math.round(P[v * 3 + 2] * 500)}`;
      let id = ids.get(key);
      if (id === undefined) { id = ids.size; ids.set(key, id); }
      out[v] = id;
    }
    return out;
  });
  const edgeCount = new Map();
  const key = (p, q) => (p < q ? p * 4194304 + q : q * 4194304 + p);
  chunks.forEach((chunk, ci) => {
    const I = chunk.indices;
    const id = vids[ci];
    for (let t = 0; t < I.length; t += 3) {
      for (const [p, q] of [[I[t], I[t + 1]], [I[t + 1], I[t + 2]], [I[t + 2], I[t]]]) {
        const k = key(id[p], id[q]);
        edgeCount.set(k, (edgeCount.get(k) || 0) + 1);
      }
    }
  });
  const level = new Float32Array(ids.size).fill(1);
  chunks.forEach((chunk, ci) => {
    const I = chunk.indices;
    const id = vids[ci];
    for (let t = 0; t < I.length; t += 3) {
      for (const [p, q] of [[I[t], I[t + 1]], [I[t + 1], I[t + 2]], [I[t + 2], I[t]]]) {
        if (edgeCount.get(key(id[p], id[q])) === 1) { level[id[p]] = 0; level[id[q]] = 0; }
      }
    }
  });
  // A few steps in, rising evenly: the scan's stepped edge melts into the filled surface behind it
  let next = level;
  for (let ring = 1; ring < EDGE_FADE_RINGS; ring++) {
    const prev = next;
    next = new Float32Array(prev);
    const value = ring / EDGE_FADE_RINGS;
    chunks.forEach((chunk, ci) => {
      const I = chunk.indices;
      const id = vids[ci];
      for (let t = 0; t < I.length; t += 3) {
        const a = id[I[t]];
        const b = id[I[t + 1]];
        const c = id[I[t + 2]];
        if (prev[a] < 1 || prev[b] < 1 || prev[c] < 1) for (const v of [a, b, c]) if (prev[v] === 1) next[v] = value;
      }
    });
  }
  // Only the room's own walls, floor and ceiling fade; furniture keeps its edges
  return vids.map((id, ci) => {
    const W = chunks[ci].wallIndices;
    return Float32Array.from(id, (v, i) => {
      const w = W ? Math.round(W[i]) : 0;
      return w >= 0 || w === -2 ? next[v] : 1;
    });
  });
}
