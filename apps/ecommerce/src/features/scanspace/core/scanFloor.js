/**
 * Finds the scanned floor, triangle by triangle, so a new floor can take its place: all of the floor (the uneven bits,
 * the seam into the walls, the bare patches under furniture) and nothing else (pieces, rugs, things lying on it).
 * Works on the chunks from `parseScanMeshBinary`, in room coordinates (floor at about y = 0). Pure: no three.js.
 *
 * The floor is not perfectly level in a scan (a few cm over a room), so heights are taken against the floor's own
 * height nearby, from a grid of the flat, upward-facing surface near y = 0.
 */

import { finish } from './scanObjects.js';

export { finish };

/** Grid cell for the floor's height (m). */
const HEIGHT_CELL = 0.3;
/** Flat upward surface this close to y = 0 is taken as floor for the height grid (m). */
const SEED_BAND = 0.08;
/** A cell's floor is its lower flat surface (this share up from the lowest), not a flat top lying on it (a board, a
 * low box), and stays within SEED_DRIFT of the room's usual floor height. */
const SEED_SHARE = 0.3;
const SEED_DRIFT = 0.035;
const SEED_NORMAL_Y = 0.9;
/** A floor triangle: all of it within this of the local floor (m), facing up at least this much. */
const FLOOR_TOP = 0.04;
const FLOOR_BOTTOM = -0.08;
const FLOOR_NORMAL_Y = 0.55;
/** Lower than this (m), anything not part of a piece is floor, whatever way it faces (the seam into the walls,
 * crumpled scan at the edges). */
const SEAM_TOP = 0.022;
/** Small bumps of scan noise on open floor, up to this high (m), are floor too when floor surrounds them. */
const BUMP_TOP = 0.06;
const BUMP_CELL = 0.05;
const BUMP_REACH = 2;
const BUMP_SHARE = 0.7;
/** The floor reaches this far out of the room outline (m): under the walls' scanned foot. */
const OUTLINE_MARGIN = 0.05;
/** Bits of a piece that are really floor around its foot: this low and flat. A piece lower than PIECE_LOW_M (a rug,
 * a blanket) keeps all of itself. */
const PIECE_FLOOR_TOP = 0.025;
const PIECE_FLOOR_NORMAL_Y = 0.75;
export const PIECE_LOW_M = 0.15;

function insidePolygon(x, z, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if ((a.z > z) !== (b.z > z) && x < (b.x - a.x) * (z - a.z) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

function edgeDistance(x, z, poly) {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len2 = dx * dx + dz * dz || 1e-9;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / len2));
    best = Math.min(best, Math.hypot(x - a.x - t * dx, z - a.z - t * dz));
  }
  return best;
}

/** Inside the room outline, or within `margin` of it outside. */
export function inRoom(x, z, poly, margin = OUTLINE_MARGIN) {
  return insidePolygon(x, z, poly) || edgeDistance(x, z, poly) <= margin;
}

/** Distance (m) from the room outline's nearest wall line. */
export function outlineDistance(x, z, poly) {
  return edgeDistance(x, z, poly);
}

function bounds(poly) {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const p of poly) {
    minX = Math.min(minX, p.x);
    minZ = Math.min(minZ, p.z);
    maxX = Math.max(maxX, p.x);
    maxZ = Math.max(maxZ, p.z);
  }
  return { minX, minZ, maxX, maxZ };
}

/** The ball round all corners of a mesh (x, y, z each), as BufferGeometry.computeBoundingSphere finds it. */
export function ballOf(P) {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let v = 0; v < P.length; v += 3) {
    const x = P[v], y = P[v + 1], z = P[v + 2];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  }
  const x = (x0 + x1) * 0.5, y = (y0 + y1) * 0.5, z = (z0 + z1) * 0.5;
  let far = 0;
  for (let v = 0; v < P.length; v += 3) {
    const dx = P[v] - x, dy = P[v + 1] - y, dz = P[v + 2] - z, d = dx * dx + dy * dy + dz * dz;
    if (d > far) far = d;
  }
  return { x, y, z, r: Math.sqrt(far) };
}

const chunkShapes = new WeakMap();
/**
 * What three.js would work out of a chunk's surface each time it is drawn anew, once: its bounding ball { x, y, z, r }
 * and each corner's `normals` (as BufferGeometry.computeVertexNormals makes them), from all of its triangles.
 */
export function chunkShape(chunk) {
  const { positions: P, indices: I } = chunk;
  let shape = chunkShapes.get(P);
  if (shape?.of === I) return shape;
  const normals = new Float32Array(P.length);
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const ux = P[c] - P[b], uy = P[c + 1] - P[b + 1], uz = P[c + 2] - P[b + 2];
    const vx = P[a] - P[b], vy = P[a + 1] - P[b + 1], vz = P[a + 2] - P[b + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const o of [a, b, c]) {
      normals[o] += nx;
      normals[o + 1] += ny;
      normals[o + 2] += nz;
    }
  }
  for (let v = 0; v < normals.length; v += 3) {
    const k = 1 / (Math.sqrt(normals[v] ** 2 + normals[v + 1] ** 2 + normals[v + 2] ** 2) || 1);
    normals[v] *= k;
    normals[v + 1] *= k;
    normals[v + 2] *= k;
  }
  shape = { of: I, ...ballOf(P), normals };
  chunkShapes.set(P, shape);
  return shape;
}

/** Per triangle of a chunk: centre, unit normal's y, area, and the lowest and highest corner (y). */
function triangleInfo(chunk) {
  const P = chunk.positions;
  const I = chunk.indices;
  const n = I.length / 3;
  const info = { cx: new Float32Array(n), cz: new Float32Array(n), ny: new Float32Array(n), area: new Float32Array(n) };
  for (let t = 0; t < n; t++) {
    const a = I[t * 3] * 3;
    const b = I[t * 3 + 1] * 3;
    const c = I[t * 3 + 2] * 3;
    const ux = P[b] - P[a];
    const uy = P[b + 1] - P[a + 1];
    const uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a];
    const vy = P[c + 1] - P[a + 1];
    const vz = P[c + 2] - P[a + 2];
    const nx = uy * vz - uz * vy;
    const nyRaw = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, nyRaw, nz);
    info.cx[t] = (P[a] + P[b] + P[c]) / 3;
    info.cz[t] = (P[a + 2] + P[b + 2] + P[c + 2]) / 3;
    info.ny[t] = len > 1e-12 ? nyRaw / len : 0;
    info.area[t] = len / 2;
  }
  return info;
}

/**
 * The floor's height across the room, from flat upward surface near y = 0: a grid of weighted medians, gaps filled
 * from their neighbours. Returns `height(x, z)` (bilinear) and the room's typical floor height.
 */
function floorHeightGrid(chunks, infos, poly, excluded) {
  const b = bounds(poly);
  const minX = b.minX - HEIGHT_CELL;
  const minZ = b.minZ - HEIGHT_CELL;
  const nx = Math.max(1, Math.ceil((b.maxX - minX + HEIGHT_CELL) / HEIGHT_CELL) + 1);
  const nz = Math.max(1, Math.ceil((b.maxZ - minZ + HEIGHT_CELL) / HEIGHT_CELL) + 1);
  const samples = Array.from({ length: nx * nz }, () => []);
  const all = [];
  chunks.forEach((chunk, ci) => {
    const info = infos[ci];
    const P = chunk.positions;
    const I = chunk.indices;
    const skip = excluded[ci];
    for (let t = 0; t < info.ny.length; t++) {
      if (info.ny[t] < SEED_NORMAL_Y || skip?.[t]) continue;
      const y = (P[I[t * 3] * 3 + 1] + P[I[t * 3 + 1] * 3 + 1] + P[I[t * 3 + 2] * 3 + 1]) / 3;
      if (Math.abs(y) > SEED_BAND) continue;
      const gx = Math.floor((info.cx[t] - minX) / HEIGHT_CELL);
      const gz = Math.floor((info.cz[t] - minZ) / HEIGHT_CELL);
      if (gx < 0 || gz < 0 || gx >= nx || gz >= nz) continue;
      samples[gz * nx + gx].push(y, info.area[t]);
      all.push(y, info.area[t]);
    }
  });
  const percentile = (list, share) => {
    const pairs = [];
    let total = 0;
    for (let i = 0; i < list.length; i += 2) {
      pairs.push([list[i], list[i + 1]]);
      total += list[i + 1];
    }
    pairs.sort((p, q) => p[0] - q[0]);
    let acc = 0;
    for (const [y, w] of pairs) {
      acc += w;
      if (acc >= total * share) return y;
    }
    return pairs.length ? pairs[pairs.length - 1][0] : 0;
  };
  const typical = all.length ? Math.max(-0.05, Math.min(0.05, percentile(all, 0.5))) : 0;
  let grid = new Float32Array(nx * nz).fill(NaN);
  samples.forEach((list, i) => {
    // a cell needs some floor seen in it (5 cm² or so) to count
    let w = 0;
    for (let k = 1; k < list.length; k += 2) w += list[k];
    if (w >= 0.005) grid[i] = Math.max(typical - SEED_DRIFT, Math.min(typical + SEED_DRIFT, percentile(list, SEED_SHARE)));
  });
  // gaps from their neighbours, a ring at a time
  for (let pass = 0; pass < Math.max(nx, nz); pass++) {
    let missing = 0;
    const next = new Float32Array(grid);
    for (let gz = 0; gz < nz; gz++) {
      for (let gx = 0; gx < nx; gx++) {
        const i = gz * nx + gx;
        if (!Number.isNaN(grid[i])) continue;
        let sum = 0;
        let count = 0;
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            const x = gx + dx;
            const z = gz + dz;
            if (x < 0 || z < 0 || x >= nx || z >= nz) continue;
            const v = grid[z * nx + x];
            if (!Number.isNaN(v)) {
              sum += v;
              count++;
            }
          }
        }
        if (count) next[i] = sum / count;
        else missing++;
      }
    }
    grid = next;
    if (!missing) break;
  }
  for (let i = 0; i < grid.length; i++) if (Number.isNaN(grid[i])) grid[i] = typical;
  // one light smoothing, so a cell's height does not step at its edge
  const smooth = new Float32Array(grid.length);
  for (let gz = 0; gz < nz; gz++) {
    for (let gx = 0; gx < nx; gx++) {
      let sum = 0;
      let count = 0;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const x = gx + dx;
          const z = gz + dz;
          if (x < 0 || z < 0 || x >= nx || z >= nz) continue;
          const w = dx === 0 && dz === 0 ? 4 : dx === 0 || dz === 0 ? 2 : 1;
          sum += grid[z * nx + x] * w;
          count += w;
        }
      }
      smooth[gz * nx + gx] = sum / count;
    }
  }
  let top = -Infinity;
  for (const v of smooth) if (v > top) top = v;
  const height = (x, z) => {
    const fx = Math.max(0, Math.min(nx - 1.001, (x - minX) / HEIGHT_CELL - 0.5));
    const fz = Math.max(0, Math.min(nz - 1.001, (z - minZ) / HEIGHT_CELL - 0.5));
    const x0 = Math.floor(fx);
    const z0 = Math.floor(fz);
    const x1 = Math.min(nx - 1, x0 + 1);
    const z1 = Math.min(nz - 1, z0 + 1);
    const tx = fx - x0;
    const tz = fz - z0;
    const first = smooth[z0 * nx + x0] * (1 - tx) + smooth[z0 * nx + x1] * tx;
    const second = smooth[z1 * nx + x0] * (1 - tx) + smooth[z1 * nx + x1] * tx;
    return first * (1 - tz) + second * tz;
  };
  return { height, typical, top };
}

/**
 * Which triangles of the scan are floor.
 * - `excluded`: per chunk, triangles that belong to pieces (never floor here; see `pieceFloor`).
 * Returns `{ floor, pieceFloor, rise, height, typical, stats }`: `floor[ci][t]` is 1 for the room's floor;
 * `pieceFloor[ci][t]` is 1 for a piece's triangle that is plain floor around its foot (for pieces taller than
 * PIECE_LOW_M); `rise[ci][t]` for floor the scan bent up that is not in a piece, until its colour is checked;
 * `height(x, z)` is the floor's height there and `typical` its usual height.
 */
export const findScanFloor = (chunks, polygon, excluded = []) => finish(findScanFloorSteps(chunks, polygon, excluded));

/** The same in steps of a few ms: it reads the whole scan. */
export function* findScanFloorSteps(chunks, polygon, excluded = []) {
  const infos = [];
  for (const chunk of chunks) {
    infos.push(triangleInfo(chunk));
    if (infos.length % 12 === 0) yield;
  }
  const skip = chunks.map((_, ci) => excluded[ci] || null);
  const { height, typical, top } = floorHeightGrid(chunks, infos, polygon, skip);
  yield;
  const floor = chunks.map(chunk => new Uint8Array(chunk.indices.length / 3));
  const pieceFloor = chunks.map(chunk => new Uint8Array(chunk.indices.length / 3));
  // Low, non-piece triangles that are not floor yet: maybe a bump of noise on open floor
  const bumps = [];
  const stats = { floor: 0, seam: 0, bumps: 0, rise: 0, pieceFloor: 0, triangles: 0 };
  const sortOut = (chunk, ci) => {
    const info = infos[ci];
    const P = chunk.positions;
    const I = chunk.indices;
    const ex = skip[ci];
    stats.triangles += info.ny.length;
    for (let t = 0; t < info.ny.length; t++) {
      // (well over the floor wherever it is: most of the room)
      if (P[I[t * 3] * 3 + 1] > top + BUMP_TOP + 0.001) continue;
      const cx = info.cx[t];
      const cz = info.cz[t];
      const ground = height(cx, cz);
      let hMin = Infinity;
      let hMax = -Infinity;
      for (let k = 0; k < 3; k++) {
        const v = I[t * 3 + k] * 3;
        const h = P[v + 1] - ground;
        if (h < hMin) hMin = h;
        if (h > hMax) hMax = h;
      }
      if (hMin < FLOOR_BOTTOM || hMax > BUMP_TOP) continue;
      if (!inRoom(cx, cz, polygon)) continue;
      const ny = info.ny[t];
      if (ex?.[t]) {
        if (hMax < PIECE_FLOOR_TOP && ny > PIECE_FLOOR_NORMAL_Y) {
          pieceFloor[ci][t] = 1;
          stats.pieceFloor++;
        }
        continue;
      }
      if (hMax < FLOOR_TOP && ny > FLOOR_NORMAL_Y) {
        floor[ci][t] = 1;
        stats.floor++;
      } else if (hMax < SEAM_TOP && ny > -0.3) {
        floor[ci][t] = 1;
        stats.seam++;
      } else if (ny > -0.3) {
        bumps.push(ci, t);
      }
    }
  };
  for (let ci = 0; ci < chunks.length; ci++) {
    sortOut(chunks[ci], ci);
    if (ci % 24 === 23) yield;
  }
  // A bump surrounded by floor is floor (noise in the scan); one by a piece or a wall is left alone
  if (bumps.length) {
    const cells = new Map();
    const key = (x, z) => `${Math.floor(x / BUMP_CELL)},${Math.floor(z / BUMP_CELL)}`;
    const mark = (x, z, isFloor) => {
      const k = key(x, z);
      const c = cells.get(k) || [0, 0];
      c[isFloor ? 0 : 1] += 1;
      cells.set(k, c);
    };
    chunks.forEach((chunk, ci) => {
      const info = infos[ci];
      for (let t = 0; t < info.ny.length; t++) {
        if (floor[ci][t]) mark(info.cx[t], info.cz[t], true);
        else if (skip[ci]?.[t]) mark(info.cx[t], info.cz[t], false);
      }
    });
    for (let i = 0; i < bumps.length; i += 2) {
      const ci = bumps[i];
      const t = bumps[i + 1];
      const info = infos[ci];
      const gx = Math.floor(info.cx[t] / BUMP_CELL);
      const gz = Math.floor(info.cz[t] / BUMP_CELL);
      let floorCells = 0;
      let seen = 0;
      let byPiece = false;
      for (let dz = -BUMP_REACH; dz <= BUMP_REACH && !byPiece; dz++) {
        for (let dx = -BUMP_REACH; dx <= BUMP_REACH; dx++) {
          const c = cells.get(`${gx + dx},${gz + dz}`);
          if (!c) continue;
          if (c[1]) {
            byPiece = true;
            break;
          }
          seen++;
          if (c[0]) floorCells++;
        }
      }
      if (byPiece || seen < 6 || floorCells < BUMP_SHARE * (2 * BUMP_REACH + 1) ** 2) continue;
      if (edgeDistance(info.cx[t], info.cz[t], polygon) < 0.12) continue;
      floor[ci][t] = 1;
      stats.bumps++;
    }
  }
  yield;
  const rise = chunks.map(chunk => new Uint8Array(chunk.indices.length / 3));
  growPieceFloor(chunks, infos, skip, floor, pieceFloor, rise, height, top, polygon, stats);
  yield;
  return { floor, pieceFloor, rise, excluded: skip, height, typical, stats };
}

/** How far up (m) the scanned floor can rise into a piece's foot and still be floor: the scan often bends the floor
 * up a few cm where it meets clutter, and those bits were taken into the piece. */
const PIECE_RISE_TOP = 0.12;
const PIECE_RISE_NORMAL_Y = 0.75;

/**
 * Floor the scan bent upwards, often where it meets clutter: flat, upward-facing triangles low down that join the
 * room's floor without a step (they share a corner with floor, or with such a triangle, and so on). In a piece they
 * become `pieceFloor` (dropped from pieces taller than PIECE_LOW_M under a new floor), elsewhere `rise`. A real low
 * top, like a plate lying on the floor, has a side going down to the floor, so it is not reached; a blanket or clothes
 * lying flat are, and only their colour tells them from floor (`keepFloorLikePieceFloor`, which makes the floor-like
 * `rise` floor).
 */
function growPieceFloor(chunks, infos, skip, floor, pieceFloor, rise, height, highest, polygon, stats) {
  const key = (P, v) => ((Math.round(P[v] * 500) + 65536) * 131072 + Math.round(P[v + 1] * 500) + 65536) * 131072 + Math.round(P[v + 2] * 500) + 65536;
  const reached = new Set();
  const candidates = [];
  chunks.forEach((chunk, ci) => {
    const info = infos[ci];
    const P = chunk.positions;
    const I = chunk.indices;
    for (let t = 0; t < info.ny.length; t++) {
      const seed = floor[ci][t] || pieceFloor[ci][t];
      if (!seed && (!(info.ny[t] > PIECE_RISE_NORMAL_Y) || P[I[t * 3] * 3 + 1] > highest + PIECE_RISE_TOP + 0.001)) continue;
      if (!seed) {
        const ground = height(info.cx[t], info.cz[t]);
        const top = Math.max(P[I[t * 3] * 3 + 1], P[I[t * 3 + 1] * 3 + 1], P[I[t * 3 + 2] * 3 + 1]) - ground;
        if (top > PIECE_RISE_TOP || !inRoom(info.cx[t], info.cz[t], polygon)) continue;
        candidates.push(ci, t);
        continue;
      }
      for (let k = 0; k < 3; k++) reached.add(key(P, I[t * 3 + k] * 3));
    }
  });
  let left = candidates;
  for (let pass = 0; pass < 200 && left.length; pass++) {
    const next = [];
    for (let i = 0; i < left.length; i += 2) {
      const ci = left[i];
      const t = left[i + 1];
      const P = chunks[ci].positions;
      const I = chunks[ci].indices;
      const keys = [key(P, I[t * 3] * 3), key(P, I[t * 3 + 1] * 3), key(P, I[t * 3 + 2] * 3)];
      if (!keys.some(k => reached.has(k))) {
        next.push(ci, t);
        continue;
      }
      for (const k of keys) reached.add(k);
      if (skip[ci]?.[t]) {
        pieceFloor[ci][t] = 1;
        stats.pieceFloor++;
      } else {
        rise[ci][t] = 1;
        stats.rise++;
      }
    }
    if (next.length === left.length) break;
    left = next;
  }
}

/** A piece this low (m) and lying flat (a mat, a blanket) takes along what lies on it: the bits with this much of the
 * squares round them (LYING_CELL wide, m) covered by the piece itself, not a shoe beside it. */
export const LYING_PIECE_M = 0.35;
const LYING_CELL = 0.05;
const LYING_SHARE = 0.5;

/** A low piece's ghosts (`parts`: room bits its photos coloured, which go with its spot) without the things lying beside
 * it, a shoe by a mat: only floor goes, and what is higher up. `found` after `keepFloorLikePieceFloor`. */
export function ghostsWithoutThings(chunks, found, parts) {
  return parts.map(({ chunk, triangles }) => {
    const P = chunks[chunk].positions;
    const I = chunks[chunk].indices;
    return { chunk, triangles: triangles.filter(t => found.floor[chunk][t] || P[I[t * 3] * 3 + 1] + P[I[t * 3 + 1] * 3 + 1] + P[I[t * 3 + 2] * 3 + 1] > 3 * LYING_PIECE_M) };
  });
}

/** The largest joined patch of "x,z" squares: a piece is sometimes cut with a sliver of something lying beside it. */
function largestPatch(cells) {
  const left = new Set(cells);
  let best = [];
  for (const start of cells) {
    if (!left.delete(start)) continue;
    const patch = [start];
    for (let i = 0; i < patch.length; i++) {
      const [x, z] = patch[i].split(',').map(Number);
      for (const next of [`${x - 1},${z}`, `${x + 1},${z}`, `${x},${z - 1}`, `${x},${z + 1}`]) if (left.delete(next)) patch.push(next);
    }
    if (patch.length > best.length) best = patch;
  }
  return best;
}

/**
 * Bits of the room's own scan on low pieces that have gone (`pieces`: their [{ chunk, triangles }] and height), what lay
 * on a mat or its own edge, that joined no piece: without it they would stay behind on the floor. The floor itself is
 * never taken; `found` after `keepFloorLikePieceFloor`, which tells flat things from it. Returns [{ chunk, triangles }].
 */
export function bitsLeftLying(chunks, found, pieces) {
  const low = pieces.filter(p => p.parts && p.height < LYING_PIECE_M);
  if (!low.length) return [];
  const covered = new Set();
  const cell = v => Math.floor(v / LYING_CELL);
  for (const { parts } of low) {
    const own = new Set();
    for (const part of parts) {
      const P = chunks[part.chunk].positions;
      const I = chunks[part.chunk].indices;
      for (const t of part.triangles) {
        const [a, b, c] = [0, 1, 2].map(k => I[t * 3 + k] * 3);
        const steps = Math.max(1, Math.ceil(Math.max(Math.hypot(P[b] - P[a], P[b + 2] - P[a + 2]), Math.hypot(P[c] - P[a], P[c + 2] - P[a + 2])) / LYING_CELL));
        for (let i = 0; i <= steps; i++) {
          for (let j = 0; j <= steps - i; j++) own.add(`${cell(P[a] + ((P[b] - P[a]) * i + (P[c] - P[a]) * j) / steps)},${cell(P[a + 2] + ((P[b + 2] - P[a + 2]) * i + (P[c + 2] - P[a + 2]) * j) / steps)}`);
        }
      }
    }
    for (const key of largestPatch(own)) covered.add(key);
  }
  const onPiece = new Map();
  const lies = (gx, gz) => {
    const key = `${gx},${gz}`;
    if (!onPiece.has(key)) {
      let near = 0;
      for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) if (covered.has(`${gx + dx},${gz + dz}`)) near++;
      onPiece.set(key, near >= LYING_SHARE * 25);
    }
    return onPiece.get(key);
  };
  return chunks.map((chunk, ci) => {
    const P = chunk.positions;
    const I = chunk.indices;
    const triangles = [];
    for (let t = 0; t < I.length / 3; t++) {
      if (found.floor[ci][t] || found.excluded[ci]?.[t]) continue;
      const [a, b, c] = [0, 1, 2].map(k => I[t * 3 + k] * 3);
      if ((P[a + 1] + P[b + 1] + P[c + 1]) / 3 > LYING_PIECE_M) continue;
      if (lies(cell((P[a] + P[b] + P[c]) / 3), cell((P[a + 2] + P[b + 2] + P[c + 2]) / 3))) triangles.push(t);
    }
    return { chunk: ci, triangles };
  }).filter(part => part.triangles.length);
}

const TOP_CELL = 0.05;

/**
 * The scanned floor's top at (x, z) (5 cm cells), counting the floor that rose into pieces' feet (`pieceFloor`), or
 * NaN where no floor was seen there. Kept on `found`, made once. For a piece's solid model: the model copied that risen floor
 * from the scan, and it goes the same way.
 */
export function scanFloorTop(chunks, found) {
  if (found.topAt) return found.topAt;
  const cells = new Map();
  const cell = (gx, gz) => gx * 65536 + gz;
  let highest = -Infinity;
  chunks.forEach((chunk, ci) => {
    const P = chunk.positions;
    const I = chunk.indices;
    const floor = found.floor[ci];
    const rise = found.pieceFloor[ci];
    for (let t = 0; t < floor.length; t++) {
      if (!floor[t] && !rise[t]) continue;
      for (let k = 0; k < 3; k++) {
        const v = I[t * 3 + k] * 3;
        const key = cell(Math.floor(P[v] / TOP_CELL), Math.floor(P[v + 2] / TOP_CELL));
        const y = P[v + 1];
        const had = cells.get(key);
        if (had === undefined || y > had) cells.set(key, y);
        if (y > highest) highest = y;
      }
    }
  });
  found.topAt = (x, z) => {
    const gx = Math.floor(x / TOP_CELL);
    const gz = Math.floor(z / TOP_CELL);
    const own = cells.get(cell(gx, gz));
    if (own !== undefined) return own;
    // a cell with no floor seen in it: its sides' (the floor's patches are not always cut at cell lines)
    let sum = 0;
    let count = 0;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const y = cells.get(cell(gx + dx, gz + dz));
      if (y === undefined) continue;
      sum += y;
      count++;
    }
    return count ? sum / count : NaN;
  };
  found.topAt.highest = highest;
  return found.topAt;
}

/** Per chunk, 1 for each triangle in the given piece part lists ([{ chunk, triangles }]). */
export function trianglesOf(chunks, partLists) {
  const out = chunks.map(() => null);
  for (const parts of partLists) {
    for (const part of parts || []) {
      const chunk = chunks[part.chunk];
      if (!chunk) continue;
      if (!out[part.chunk]) out[part.chunk] = new Uint8Array(chunk.indices.length / 3);
      for (const t of part.triangles) out[part.chunk][t] = 1;
    }
  }
  return out;
}

/** The room outline pushed out by `by` metres on every side (mitred, the mitre capped), for a floor that runs under
 * the walls' scanned foot. */
export function grownOutline(poly, by) {
  const n = poly.length;
  if (n < 3) return poly;
  let area = 0;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    area += a.x * b.z - b.x * a.z;
  }
  // outward normal of an edge a→b, for either winding
  const sign = area > 0 ? 1 : -1;
  const normals = poly.map((a, i) => {
    const b = poly[(i + 1) % n];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    return { x: sign * dz / len, z: -sign * dx / len };
  });
  return poly.map((p, i) => {
    const n0 = normals[(i - 1 + n) % n];
    const n1 = normals[i];
    let mx = n0.x + n1.x;
    let mz = n0.z + n1.z;
    const len = Math.hypot(mx, mz);
    if (len < 1e-6) return { x: p.x + n1.x * by, z: p.z + n1.z * by };
    mx /= len;
    mz /= len;
    const cos = Math.max(0.35, mx * n1.x + mz * n1.z);
    return { x: p.x + mx * by / cos, z: p.z + mz * by / cos };
  });
}
