/**
 * Furniture pieces after the cut, as the web viewer shows them (scripts/preview-scan.mjs):
 *  - applyRegroup: the cloud's own piece list (regroup.json), which replaces or corrects the pieces cut on the phone
 *  - keepWallBits: bits dropped from a piece that are really the wall or floor stay drawn while furniture stands in place
 *  - dragOutline / roomCheck / keepInRoom: a dragged piece stops at the walls (no snap to a wall on letting go)
 * Pure functions on the parsed scan chunks ({ positions, indices }) and the cut ({ objects, triangles, under, loose }).
 */
import { carried, finish, joinedPieces } from './scanObjects.js';

/** [chunk, a, b, c] triangles (vertex numbers, as the cloud lists them) -> [{ chunk, triangles }] in the chunks as cut. */
function trianglesOf(chunks) {
  const lookup = new Map();
  const num = c => {
    if (!lookup.has(c)) {
      const m = new Map();
      const I = chunks[c].indices;
      for (let t = 0; t < I.length / 3; t++) m.set(I[t * 3] + ',' + I[t * 3 + 1] + ',' + I[t * 3 + 2], t);
      lookup.set(c, m);
    }
    return lookup.get(c);
  };
  return tris => {
    const by = new Map();
    for (const [c, a, b, d] of tris || []) {
      const t = chunks[c] ? num(c).get(a + ',' + b + ',' + d) : undefined;
      if (t === undefined) continue;
      if (!by.has(c)) by.set(c, []);
      by.get(c).push(t);
    }
    return [...by].map(([chunk, l]) => ({ chunk, triangles: Uint32Array.from(l) }));
  };
}

/**
 * Bits dropped from a piece that share an edge with the room's own surface are that surface: kept drawn, or the wall
 * has small holes where furniture stands. Changes found.loose in place.
 */
export function keepWallBits(found, chunks) {
  if (!found?.loose) return;
  const gone = chunks.map(c => new Uint8Array(c.indices.length / 3));
  for (const m of [found.triangles, found.loose]) for (const parts of m.values()) for (const p of parts) for (const t of p.triangles) gone[p.chunk][t] = 1;
  const room = chunks.map((c, ci) => {
    const v = new Uint8Array(c.positions.length / 3);
    gone[ci].forEach((g, t) => {
      if (!g) for (let k = 0; k < 3; k++) v[c.indices[t * 3 + k]] = 1;
    });
    return v;
  });
  for (let pass = 0; pass < 3; pass++) {
    for (const [id, parts] of found.loose) {
      found.loose.set(id, parts.map(part => {
        const I = chunks[part.chunk].indices;
        const v = room[part.chunk];
        const back = [];
        const triangles = part.triangles.filter(t => {
          const n = v[I[t * 3]] + v[I[t * 3 + 1]] + v[I[t * 3 + 2]];
          if (n >= 2) back.push(t);
          return n < 2;
        });
        for (const t of back) for (let k = 0; k < 3; k++) v[I[t * 3 + k]] = 1;
        return { ...part, triangles };
      }));
    }
  }
}

/**
 * The cloud's piece list over the phone's cut. regroup: { pieces: { id: null | { scanOrigin, dimensions, tris, extra?,
 * under?, from? } }, hide?: tris, replace?: boolean }. With replace the list is the whole cut (found in wide pictures of
 * the scan); otherwise it corrects the phone's pieces (null: no piece; from: a new piece cut off that one).
 * extra: the scanned parts a piece's solid model lost (thin bars, a top board), drawn with the model.
 * Changes `found` in place (objects, triangles, under, loose, extra).
 */
export function applyRegroup(found, chunks, regroup) {
  if (!found || !regroup?.pieces) return found;
  const grouped = trianglesOf(chunks);
  const replace = !!regroup.replace;
  const template = found.objects[0];
  if (replace) {
    found.objects = [];
    found.triangles.clear();
    found.under.clear();
    if (found.loose) found.loose.clear();
  } else {
    found.objects = found.objects.filter(o => regroup.pieces[o.id] !== null);
  }
  if (found.loose && regroup.hide?.length) found.loose.set('__regroup_hide__', grouped(regroup.hide));
  found.extra = new Map();
  for (const [id, g] of Object.entries(regroup.pieces)) {
    if (!g) {
      found.triangles.delete(id);
      continue;
    }
    let o = found.objects.find(q => q.id === id);
    if (!o && replace) {
      o = template
        ? { ...template, id, scanSourceId: id, name: `Scanned item ${found.objects.length + 1}`, scanOrigin: { ...template.scanOrigin }, position: { ...template.position } }
        : { id, kind: 'scanned', scanSourceId: id, productId: '', name: `Scanned item ${found.objects.length + 1}`, color: '#9a9a9a', position: { x: 0, y: 0, z: 0 }, rotation: 0, scanOrigin: { x: 0, z: 0, rotation: 0 }, dimensions: { width: 0.5, depth: 0.5, height: 0.5 } };
      found.objects.push(o);
      if (g.under?.length) found.under.set(id, grouped(g.under));
    }
    // a new piece cut off a scanned one (a chair that was one with its table)
    const src = !o && g.from ? found.objects.find(q => q.id === g.from) : null;
    if (src) {
      o = { ...src, id, scanSourceId: id, name: src.name + ' b', scanOrigin: { ...src.scanOrigin }, position: { ...src.position } };
      found.objects.push(o);
    }
    if (!o) continue;
    o.scanOrigin = { ...o.scanOrigin, ...g.scanOrigin };
    o.position = { ...o.position, x: g.scanOrigin.x, z: g.scanOrigin.z };
    o.rotation = g.scanOrigin.rotation;
    o.dimensions = { ...o.dimensions, ...g.dimensions };
    found.triangles.set(id, grouped(g.tris));
    if (g.extra?.length) found.extra.set(id, grouped(g.extra));
  }
  return found;
}

const ON_TOP_CELL_M = 0.03;
const ON_TOP_FROM_M = [-0.25, 0.05]; // from the piece's top to where such a thing begins
const ON_TOP_LEAST_HEIGHT_M = 0.4;
const ON_TOP_ASIDE_M = 0.3;
const ON_TOP_OVER = 0.9;
const ON_TOP_LEAST_M2 = 0.05;
const ON_TOP_OFF_WALL_M = 0.1;
const ON_TOP_FLAT = 0.6;
/**
 * What stands loose on a piece and belongs to none (a ball on a wardrobe) goes with that piece: an island of the scan
 * joined to nothing else, over its footprint, that begins at its top. A bulge of the wall is flat on it: that stays.
 * Changes `found` in place (triangles, extra, onTop: [{ id, low, high, has(x, z) }]).
 */
export function thingsOnTop(found, chunks, polygon, ceiling) {
  const boxes = (found?.objects || []).filter(o => o.scanOrigin && o.dimensions.height >= ON_TOP_LEAST_HEIGHT_M && found.triangles.has(o.scanSourceId)).map(o => ({
    o, c: Math.cos(o.scanOrigin.rotation), s: Math.sin(o.scanOrigin.rotation), w: o.dimensions.width / 2, d: o.dimensions.depth / 2, top: o.dimensions.height,
  }));
  if (!boxes.length || !(polygon?.length > 2)) return;
  const edges = polygon.map((a, i) => {
    const b = polygon[(i + 1) % polygon.length], l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    return { a, l, x: (b.x - a.x) / l, z: (b.z - a.z) / l };
  });
  const own = chunks.map(c => new Uint8Array(c.indices.length / 3));
  for (const m of [found.triangles, found.loose, found.extra]) if (m) for (const parts of m.values()) for (const q of parts) for (const t of q.triangles) own[q.chunk][t] = 1;
  /** How far (m) a place lies outside a piece's footprint. */
  const aside = (b, x, z) => {
    const u = x - b.o.scanOrigin.x, v = z - b.o.scanOrigin.z;
    return Math.max(Math.abs(u * b.c - v * b.s) - b.w, Math.abs(u * b.s + v * b.c) - b.d);
  };
  const lowest = Math.min(...boxes.map(b => b.top)) + ON_TOP_FROM_M[0];
  const cells = new Map(), all = [];
  const cellOf = (x, y, z) => ((Math.floor(x / ON_TOP_CELL_M) + 2048) * 4096 + Math.floor(y / ON_TOP_CELL_M) + 2048) * 4096 + Math.floor(z / ON_TOP_CELL_M) + 2048;
  chunks.forEach(({ positions: P, indices: I }, chunk) => {
    for (let t = 0; t < I.length / 3; t++) {
      if (own[chunk][t]) continue;
      const A = I[t * 3] * 3, B = I[t * 3 + 1] * 3, C = I[t * 3 + 2] * 3;
      const y = (P[A + 1] + P[B + 1] + P[C + 1]) / 3;
      if (!(y > lowest) || y > ceiling - 0.1) continue;
      const x = (P[A] + P[B] + P[C]) / 3, z = (P[A + 2] + P[B + 2] + P[C + 2]) / 3;
      if (!boxes.some(b => y > b.top + ON_TOP_FROM_M[0] && aside(b, x, z) < ON_TOP_ASIDE_M)) continue;
      let far = Infinity, wall = null;
      for (const e of edges) {
        const u = Math.max(0, Math.min(e.l, (x - e.a.x) * e.x + (z - e.a.z) * e.z)), f = Math.hypot(x - e.a.x - e.x * u, z - e.a.z - e.z * u);
        if (f < far) { far = f; wall = e; }
      }
      if (far < ON_TOP_OFF_WALL_M) continue;
      const ux = P[B] - P[A], uy = P[B + 1] - P[A + 1], uz = P[B + 2] - P[A + 2], vx = P[C] - P[A], vy = P[C + 1] - P[A + 1], vz = P[C + 2] - P[A + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, two = Math.hypot(nx, ny, nz);
      const k = cellOf(x, y, z);
      if (!cells.has(k)) cells.set(k, []);
      cells.get(k).push(all.length);
      all.push({ chunk, t, x, y, z, area: two / 2, flat: Math.abs(nx * wall.z - nz * wall.x) > 0.9 * two });
    }
  });
  const seen = new Uint8Array(all.length);
  for (const [first, here] of cells) {
    if (seen[here[0]]) continue;
    const island = [], stack = [first];
    for (const n of here) seen[n] = 1;
    while (stack.length) {
      const k = stack.pop();
      for (const n of cells.get(k)) island.push(all[n]);
      for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) for (let c = -1; c < 2; c++) {
        const next = k + (a * 4096 + b) * 4096 + c, there = cells.get(next);
        if (!there || seen[there[0]]) continue;
        for (const n of there) seen[n] = 1;
        stack.push(next);
      }
    }
    const area = island.reduce((sum, q) => sum + q.area, 0);
    if (area < ON_TOP_LEAST_M2) continue;
    if (island.reduce((sum, q) => sum + (q.flat ? q.area : 0), 0) > area * ON_TOP_FLAT) continue;
    const low = island.reduce((least, q) => Math.min(least, q.y), Infinity), high = island.reduce((most, q) => Math.max(most, q.y), -Infinity);
    const b = boxes.find(p => low > p.top + ON_TOP_FROM_M[0] && low < p.top + ON_TOP_FROM_M[1] && island.reduce((n, q) => n + (aside(p, q.x, q.z) < 0.05 ? 1 : 0), 0) > island.length * ON_TOP_OVER);
    if (!b) continue;
    const id = b.o.scanSourceId;
    (found.onTop ||= []).push({ id, low, high, has: (x, z) => aside(b, x, z) < 0.05 });
    const by = new Map();
    for (const q of island) {
      if (!by.has(q.chunk)) by.set(q.chunk, []);
      by.get(q.chunk).push(q.t);
    }
    const parts = [...by].map(([chunk, l]) => ({ chunk, triangles: Uint32Array.from(l) }));
    found.triangles.set(id, [...found.triangles.get(id), ...parts]);
    (found.extra ||= new Map()).set(id, [...(found.extra.get(id) || []), ...parts]);
  }
}

/** Whether a fill of the cloud's (its corners' places) lies in such a thing: it took the thing's side for a wall. */
export function fillOnTop({ low, high, has }, places) {
  for (let i = 0; i < places.length; i += 3) if (places[i + 1] < low || places[i + 1] > high || !has(places[i], places[i + 2])) return false;
  return true;
}

/**
 * The room's outline for dragging: the scan's own outline, with each wall where its scanned surface is (they lean in by
 * up to some 15 cm), and without a corner that lies behind a scanned inner wall (the outline has only the outer walls).
 */
export const dragOutline = (base, chunks, found) => finish(dragOutlineSteps(base, chunks, found));

/** The same in steps of a few ms: it reads the whole scan, once per loaded room. */
export function* dragOutlineSteps(base, chunks, found) {
  const n = base.length;
  if (n < 3) return base;
  const area = base.reduce((s, a, i) => s + a.x * base[(i + 1) % n].z - base[(i + 1) % n].x * a.z, 0);
  const poly0 = area > 0 ? base : [...base].reverse();
  // (n points into the room)
  const edges = poly0.map((a, i) => {
    const b = poly0[(i + 1) % n];
    const L = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    const ux = (b.x - a.x) / L;
    const uz = (b.z - a.z) / L;
    return { a, ux, uz, nx: -uz, nz: ux, L, at: [] };
  });
  const own = chunks.map(c => new Uint8Array(c.indices.length / 3));
  for (const m of [found?.triangles, found?.loose, found?.extra]) if (m) for (const parts of m.values()) for (const q of parts) for (const i of q.triangles) own[q.chunk][i] = 1;
  const S = []; // samples of the room's own surface (x, y, z), about every 4 cm
  const sample = (ch, ci) => {
    const P = ch.positions;
    const I = ch.indices;
    for (let i = 0; i < I.length / 3; i++) {
      if (own[ci][i]) continue;
      const A = I[i * 3] * 3, B = I[i * 3 + 1] * 3, C = I[i * 3 + 2] * 3;
      const ux = P[B] - P[A], uy = P[B + 1] - P[A + 1], uz = P[B + 2] - P[A + 2];
      const vx = P[C] - P[A], vy = P[C + 1] - P[A + 1], vz = P[C + 2] - P[A + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const two = Math.hypot(nx, ny, nz);
      if (!two) continue;
      const x = P[A] + (ux + vx) / 3, y = P[A + 1] + (uy + vy) / 3, z = P[A + 2] + (uz + vz) / 3;
      if (y > 0.1 && y < 1.9) {
        for (const e of edges) {
          const d = (x - e.a.x) * e.nx + (z - e.a.z) * e.nz;
          const s = (x - e.a.x) * e.ux + (z - e.a.z) * e.uz;
          if (Math.abs(d) < 0.2 && s > 0 && s < e.L && Math.abs(nx * e.nx + nz * e.nz) > 0.7 * two) e.at.push([d, two]);
        }
      }
      const k = Math.max(1, Math.ceil(Math.max(Math.hypot(ux, uy, uz), Math.hypot(vx, vy, vz)) / 0.04));
      for (let a = 0; a < k; a++) {
        for (let b = 0; a + b < k; b++) {
          const f = (a + 0.33) / k, g = (b + 0.33) / k;
          S.push(P[A] + ux * f + vx * g, P[A + 1] + uy * f + vy * g, P[A + 2] + uz * f + vz * g);
        }
      }
    }
  };
  for (let ci = 0; ci < chunks.length; ci++) {
    sample(chunks[ci], ci);
    if (ci % 6 === 5) yield;
  }
  for (const e of edges) {
    // where three quarters of the wall's surface is behind
    e.at.sort((a, b) => a[0] - b[0]);
    const all = e.at.reduce((s, q) => s + q[1], 0);
    let sum = 0;
    e.inset = all < 0.5 ? 0 : Math.max(0, e.at.find(q => (sum += q[1]) >= all * 0.75)[0]);
  }
  const corner = edges.map((e, i) => {
    // where edge i-1 and edge i meet once both moved in
    const f = edges[(i + n - 1) % n];
    const cross = f.ux * e.uz - f.uz * e.ux;
    if (Math.abs(cross) < 0.1) return { x: e.a.x + e.nx * e.inset, z: e.a.z + e.nz * e.inset };
    const px = e.a.x + e.nx * e.inset - f.a.x - f.nx * f.inset;
    const pz = e.a.z + e.nz * e.inset - f.a.z - f.nz * f.inset;
    const k = (px * e.uz - pz * e.ux) / cross;
    return { x: f.a.x + f.nx * f.inset + f.ux * k, z: f.a.z + f.nz * f.inset + f.uz * k };
  });
  const CELL = 0.05;
  const poly = [];
  const bits = v => {
    let k = 0;
    for (; v; v >>= 1) k += v & 1;
    return k;
  };
  for (let i = 0; i < n; i++) {
    const c = corner[i];
    const e = edges[i];
    const f = edges[(i + n - 1) % n];
    const W = Math.floor(e.L / CELL);
    const H = Math.floor(f.L / CELL);
    // The biggest rectangle in this corner with nothing scanned in it, if scanned walls stand along both its inner sides
    const cutCorner = function* () {
      const hit = new Uint8Array(W * H);
      const tall = new Uint8Array(W * H);
      const mark = (from, to) => {
        for (let s = from; s < to; s += 3) {
          const dx = S[s] - c.x, dz = S[s + 2] - c.z;
          const a = Math.floor((dx * e.ux + dz * e.uz) / CELL);
          const b = Math.floor(-(dx * f.ux + dz * f.uz) / CELL);
          if (a < 0 || b < 0 || a >= W || b >= H) continue;
          hit[b * W + a] = 1;
          if (S[s + 1] > 0.1 && S[s + 1] < 1.9) tall[b * W + a] |= 1 << Math.floor((S[s + 1] - 0.1) / 0.3);
        }
      };
      for (let s = 0; s < S.length; s += 45000) {
        mark(s, Math.min(S.length, s + 45000));
        yield;
      }
      const sum = new Int32Array((W + 1) * (H + 1));
      for (let b = 0; b < H; b++) for (let a = 0; a < W; a++) sum[(b + 1) * (W + 1) + a + 1] = hit[b * W + a] + sum[b * (W + 1) + a + 1] + sum[(b + 1) * (W + 1) + a] - sum[b * (W + 1) + a];
      let best = null;
      for (let b = 8; b <= H; b++) for (let a = 8; a <= W; a++) if ((!best || a * b > best[0] * best[1]) && sum[b * (W + 1) + a] <= a * b * 0.01) best = [a, b];
      if (!best) return null;
      // a wall: surface at half of the heights or more, up to 20 cm past the side; its place is the middle one
      const side = (len, depth, cell) => {
        const at = [];
        for (let s = 0; s < len; s++) {
          let v = 0, first = -1;
          for (let d = -2; d < 4; d++) {
            if (depth + d < 0) continue;
            const q = cell(s, depth + d);
            if (q) {
              v |= q;
              if (first < 0 && bits(v) >= 3) first = depth + d;
            }
          }
          if (first >= 0) at.push(first);
        }
        at.sort((x, y) => x - y);
        return { part: at.length / len, at: (at[at.length >> 1] + 1) * CELL };
      };
      const A = side(best[1], best[0], (s, d) => (d < W ? tall[s * W + d] : 0));
      const B = side(best[0], best[1], (s, d) => (d < H ? tall[d * W + s] : 0));
      return A.part >= 0.5 && B.part >= 0.5 ? [A.at, B.at] : null;
    };
    const cut = Math.abs(e.ux * f.ux + e.uz * f.uz) < 0.2 && W > 0 && H > 0 && (yield* cutCorner());
    if (!cut) {
      poly.push(c);
      continue;
    }
    const at = (a, b) => ({ x: c.x + e.ux * a - f.ux * b, z: c.z + e.uz * a - f.uz * b });
    poly.push(at(0, cut[1]), at(cut[0], cut[1]), at(cut[0], 0));
  }
  return poly;
}

/** Where a floor point is past the walls: the way back in, its length, and which wall. null inside the room. */
export function pastWall(x, z, poly) {
  let isIn = false;
  let best = null;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j], b = poly[i], dx = b.x - a.x, dz = b.z - a.z;
    if ((a.z > z) !== (b.z > z) && x < a.x + dx * (z - a.z) / dz) isIn = !isIn;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1)));
    const px = a.x + t * dx - x, pz = a.z + t * dz - z, d = Math.hypot(px, pz);
    if (!best || d < best.d) best = { x: px, z: pz, d, wall: i };
  }
  return isIn || !best || best.d < 1e-6 ? null : best;
}

/** The points [x, z] without those well inside, which no outline touches: in the eight-cornered shape between the points furthest out each way. */
export function outermost(points) {
  if (points.length < 200) return points;
  const ways = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const far = ways.map(() => -Infinity), corner = ways.map(() => points[0]);
  for (const p of points) {
    const x = p[0], z = p[1];
    if (x > far[0]) { far[0] = x; corner[0] = p; }
    if (x + z > far[1]) { far[1] = x + z; corner[1] = p; }
    if (z > far[2]) { far[2] = z; corner[2] = p; }
    if (z - x > far[3]) { far[3] = z - x; corner[3] = p; }
    if (-x > far[4]) { far[4] = -x; corner[4] = p; }
    if (-x - z > far[5]) { far[5] = -x - z; corner[5] = p; }
    if (-z > far[6]) { far[6] = -z; corner[6] = p; }
    if (x - z > far[7]) { far[7] = x - z; corner[7] = p; }
  }
  const sides = corner.map((a, i) => {
    const b = corner[(i + 1) % 8];
    return [a[0], a[1], b[0] - a[0], b[1] - a[1]];
  }).filter(([, , x, z]) => x || z);
  return points.filter(([x, z]) => {
    for (const [ax, az, ux, uz] of sides) if (ux * (z - az) - uz * (x - ax) < 1e-9) return true;
    return false;
  });
}

/** [x, z] points of a piece (its own frame) -> its outline on the floor, a point every 3 cm (convex). */
export function outlineOf(points, item) {
  let P = points.slice();
  if (!P.length) {
    const r = item.scanOrigin.rotation, c = Math.cos(r), s = Math.sin(r), w = item.dimensions.width / 2, h = item.dimensions.depth / 2;
    P = [[-w, -h], [w, -h], [w, h], [-w, h]].map(([a, b]) => [a * c + b * s, b * c - a * s]);
  }
  P = outermost(P);
  P.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = L => {
    const h = [];
    for (const p of L) {
      while (h.length > 1 && (h[h.length - 1][0] - h[h.length - 2][0]) * (p[1] - h[h.length - 2][1]) - (h[h.length - 1][1] - h[h.length - 2][1]) * (p[0] - h[h.length - 2][0]) <= 0) h.pop();
      h.push(p);
    }
    h.pop();
    return h;
  };
  const H = [...half(P), ...half(P.slice().reverse())];
  const out = [];
  H.forEach((a, i) => {
    const b = H[(i + 1) % H.length];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.03));
    for (let k = 0; k < n; k++) out.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
  });
  return out;
}

function onFloor(parts) {
  return parts.flatMap(([o, F]) => {
    const r = o.rotation - o.scanOrigin.rotation, c = Math.cos(r), s = Math.sin(r);
    return F.map(([a, b]) => [o.position.x + a * c + b * s, o.position.z + b * c - a * s]);
  });
}

/** The piece with the small things that go along (each [item, outline]), and how far each wall already cuts into them. */
export function roomCheck(item, items, outline, poly) {
  const parts = [item, ...joinedPieces(item, items)].map(o => [o, outline(o)]);
  const over = {};
  for (const [x, z] of onFloor(parts)) {
    const p = pastWall(x, z, poly);
    if (p) over[p.wall] = Math.max(over[p.wall] || 0, p.d);
  }
  return { parts, over };
}

/**
 * Slides a moved piece (and what goes with it) back until all of it is inside the walls. One that was scanned into a
 * wall comes out of it as it is moved (by as much as it was moved), without a jump. With no room for it there it
 * stays where it was. Changes the items' position and rotation in place.
 */
export function keepInRoom(item, before, check, moved, poly) {
  if (!(poly?.length > 2)) return;
  const shift = (x, z) => {
    for (const [o] of check.parts) o.position = { ...o.position, x: o.position.x + x, z: o.position.z + z };
  };
  const c = pastWall(item.position.x, item.position.z, poly);
  if (c) shift(c.x, c.z);
  for (let pass = 0; pass < 60; pass++) {
    let worst = null;
    for (const [x, z] of onFloor(check.parts)) {
      const p = pastWall(x, z, poly);
      const by = p ? p.d - Math.max(0, (check.over[p.wall] || 0) - moved) : 0;
      if (by > 0.001 && (!worst || by > worst.by)) worst = { ...p, by };
    }
    if (!worst) return;
    const k = (worst.by + 0.0005) / worst.d;
    shift(worst.x * k, worst.z * k);
  }
  const now = { position: { ...item.position }, rotation: item.rotation };
  item.position = { ...before.position };
  item.rotation = before.rotation;
  for (const [o] of check.parts.slice(1)) {
    const at = carried(o, now, before);
    o.position = { ...o.position, x: at.x, z: at.z };
    o.rotation = at.rotation;
  }
}
