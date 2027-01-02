// Where the doors, windows, curtains and pictures are in the walls, from what the photos show there, and the built-in
// cabinets, shelves and pipes, and doors in the wall's own colour, from what a vision model saw (wall_look.py): the app
// leaves them as they are when a wall is painted. Uses the app's own code for the walls (inner ones too) and the pieces.
// usage: wall_openings.mjs photos <scan dir> <out.json>              the photos that show the walls, most of them first
//        wall_openings.mjs flat <scan dir> <out.json> [photo_labels.json]   each wall straight on: which photo shows each
//          spot, and where the surface is there (for wall_look.py)
//        wall_openings.mjs walls <scan dir> <out.json> [photo_labels.json]  the walls alone (for flat_surfaces.py)
//        wall_openings.mjs find <scan dir> <labels.json> <out.json> [photo_labels.json] [regroup.json] [wall_look.json]
//   labels.json: { names: { id: name }, photos: { file: { w, h, at } } }, beside it labels.bin: at each `at` w x h bytes
//   of what each spot is and w x h bytes of how sure (0..255), rows from the top
import fs from 'node:fs';
import path from 'node:path';
import { parseScanMeshBinary } from '../../apps/ecommerce/src/features/scanspace/core/scanMeshBinary.js';
import { applyRegroup, dragOutline, keepWallBits } from '../../apps/ecommerce/src/features/scanspace/core/pieceLayout.js';
import { segmentScanObjects, trimScanShards } from '../../apps/ecommerce/src/features/scanspace/core/scanObjects.js';
import { openingsOn, wallFrames } from '../../apps/ecommerce/src/features/scanspace/core/wallPaint.js';

const [what, dir, ...rest] = process.argv.slice(2);
const json = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const preview = json(path.join(dir, 'room-preview.json'));
const manifest = preview.metadata.scanMesh;
const { chunks } = parseScanMeshBinary(fs.readFileSync(path.join(dir, 'mesh.bin')), manifest);
trimScanShards(chunks);
const height = Number(preview.ceiling_height_m) || 2.6;
const polygon = preview.metadata.floorPolygon;
const fileOf = chunks.map(c => manifest.keyframes.find(k => k.id === c.id)?.textureFile || '');
const REACH = 0.8;
/** Photos looked at, at most: the ones that show the most wall. */
const MOST = Number(process.env.MOST) || 60;

/** `each(frame number, along, up, front, chunk, u, v, area)` for spots about `step` m apart on what faces the room near a wall. */
function onWalls(frames, step, skip, each) {
  chunks.forEach((c, ci) => {
    const { positions: P, indices: I, uvs: U } = c;
    for (let t = 0; t < I.length / 3; t++) {
      if (skip?.[ci][t]) continue;
      const [a, b, d] = [I[t * 3], I[t * 3 + 1], I[t * 3 + 2]];
      const [ux, uy, uz] = [0, 1, 2].map(k => P[b * 3 + k] - P[a * 3 + k]);
      const [vx, vy, vz] = [0, 1, 2].map(k => P[d * 3 + k] - P[a * 3 + k]);
      const [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
      const two = Math.hypot(nx, ny, nz);
      if (!two || Math.abs(ny) > 0.8 * two) continue;
      const on = frames.map((f, i) => ({ f, i })).filter(({ f }) => {
        const [x, z] = [P[a * 3] - f.x, P[a * 3 + 2] - f.z];
        const along = x * f.ux + z * f.uz;
        return nx * f.nx + nz * f.nz > 0.3 * two && Math.abs(x * f.nx + z * f.nz) < REACH && along > -0.5 && along < f.length + 0.5;
      });
      if (!on.length) continue;
      const k = Math.max(1, Math.ceil(Math.max(Math.hypot(ux, uy, uz), Math.hypot(vx, vy, vz), Math.hypot(ux - vx, uy - vy, uz - vz)) / step));
      for (let i = 0; i < k; i++) {
        for (let j = 0; i + j < k; j++) {
          const p = (i + 1 / 3) / k;
          const q = (j + 1 / 3) / k;
          const [x, y, z] = [P[a * 3] + ux * p + vx * q, P[a * 3 + 1] + uy * p + vy * q, P[a * 3 + 2] + uz * p + vz * q];
          if (y < 0 || y > height) continue;
          const [u, v] = [0, 1].map(e => U[a * 2 + e] * (1 - p - q) + U[b * 2 + e] * p + U[d * 2 + e] * q);
          for (const { f, i: n } of on) {
            const along = (x - f.x) * f.ux + (z - f.z) * f.uz;
            const front = (x - f.x) * f.nx + (z - f.z) * f.nz;
            if (along >= 0 && along < f.length && Math.abs(front) < REACH) each(n, along, y, front, ci, u, v, two / k / (k + 1));
          }
        }
      }
    }
  });
}

if (what === 'photos') {
  const count = new Map();
  onWalls(wallFrames(polygon), 0.05, null, (n, along, y, front, ci, u, v, area) => count.set(fileOf[ci], (count.get(fileOf[ci]) || 0) + area));
  count.delete('');
  const all = [...count.values()].reduce((s, v) => s + v, 0);
  let sum = 0;
  const photos = [];
  for (const [file, v] of [...count].sort((a, b) => b[1] - a[1])) {
    if (sum > all * 0.97 || photos.length >= MOST) break;
    sum += v;
    photos.push(file);
  }
  fs.writeFileSync(rest[0], JSON.stringify(photos));
  console.log(`${photos.length} of ${count.size} photos, with ${Math.round(100 * sum / all)}% of the walls`);
  process.exit(0);
}

/** The walls as the app sees them, and which triangles are furniture. */
function wallsOf(outlinesFile, regroupFile) {
  const found = segmentScanObjects(chunks, polygon, height, outlinesFile && fs.existsSync(outlinesFile) ? json(outlinesFile) : null);
  keepWallBits(found, chunks);
  if (regroupFile && fs.existsSync(regroupFile)) applyRegroup(found, chunks, json(regroupFile));
  const skip = chunks.map(c => new Uint8Array(c.indices.length / 3));
  for (const m of [found.triangles, found.loose, found.extra]) if (m) for (const parts of m.values()) for (const p of parts) for (const t of p.triangles) skip[p.chunk][t] = 1;
  return { frames: wallFrames(dragOutline(polygon, chunks, found), polygon), skip };
}

if (what === 'walls') {
  fs.writeFileSync(rest[0], JSON.stringify({ frames: wallsOf(rest[1]).frames, height }));
  process.exit(0);
}
if (what === 'flat') {
  // beside the json a .bin: for each wall w x h rows from the floor up of how far the surface is before the wall's line
  // (m, -9: not seen), then w x h x 3 of the photo's number (-1: none) and the place in it (0..1)
  const FLAT = 0.008;
  const { frames, skip } = wallsOf(rest[1]);
  const walls = frames.map(f => {
    const [w, h] = [Math.max(1, Math.ceil(f.length / FLAT)), Math.ceil(height / FLAT)];
    return { w, h, front: new Float32Array(w * h).fill(-9), shown: new Float32Array(w * h * 3).fill(-1) };
  });
  onWalls(frames, FLAT * 0.6, skip, (n, along, y, front, ci, u, v) => {
    const { w, h, front: at, shown } = walls[n];
    const k = Math.min(h - 1, Math.floor(y / FLAT)) * w + Math.min(w - 1, Math.floor(along / FLAT));
    if (front < at[k]) return;
    at[k] = front;
    shown.set([ci, u, v], k * 3);
  });
  fs.writeFileSync(rest[0], JSON.stringify({ frames, height, cell: FLAT, files: fileOf, walls: walls.map(q => [q.w, q.h]) }));
  fs.writeFileSync(rest[0].replace(/\.json$/, '.bin'), Buffer.concat(walls.flatMap(q => [Buffer.from(q.front.buffer), Buffer.from(q.shown.buffer)])));
  console.log(`${walls.length} walls`);
  process.exit(0);
}

const [labelsFile, outFile, outlinesFile, regroupFile, lookFile] = rest;
const labels = json(labelsFile);
const bytes = fs.readFileSync(labelsFile.replace(/\.json$/, '.bin'));
const { frames, skip } = wallsOf(outlinesFile, regroupFile);

/** What is looked for: its names, its least and largest size (m), and how sure and how full it has to be. */
const KINDS = {
  door: { names: ['door', 'double door', 'screen door'], wide: [0.55, 2.2], high: [1.6, 3], sure: 0.3, full: 0.3 },
  curtain: { names: ['curtain', 'drape'], wide: [0.4, 6], high: [0.8, 4], sure: 0.4, full: 0.6 },
  window: { names: ['windowpane', 'window', 'blind'], wide: [0.35, 6], high: [0.35, 3], sure: 0.4, full: 0.6 },
  picture: { names: ['painting', 'mirror', 'television', 'television receiver', 'screen', 'crt screen', 'monitor', 'bulletin board', 'poster', 'clock'], wide: [0.2, 3], high: [0.2, 2.2], sure: 0.7, full: 0.8 }
};
const PLAIN = ['wall', 'ceiling', 'building'];
const kindOf = {};
const plain = {};
for (const [id, name] of Object.entries(labels.names)) {
  const names = name.toLowerCase().split(/[,;]/).map(s => s.trim());
  for (const [kind, { names: wanted }] of Object.entries(KINDS)) if (names.some(n => wanted.includes(n))) kindOf[id] ||= kind;
  plain[id] = PLAIN.includes(names[0]);
}

/** How far (m) before the wall a door or picture in it can be: a wardrobe's doors are none. */
const PROUD = { door: 0.25, picture: 0.25 };
const middle = list => list.sort((a, b) => a - b)[list.length >> 1] ?? 0;
/** The strip (m) under a curtain's rail that says how wide it is. */
const RAIL = 0.5;
/** Parts of a curtain are so full of it at least, and share this much (m) of their width and of their height, to be one:
 * a dark one on a dark wall is known in parts only. */
const PART_FULL = 0.8;
const PART_SHARED = [0.2, 0.3];
const CELL = 0.02;
const grids = frames.map(f => {
  const [w, h] = [Math.max(1, Math.ceil(f.length / CELL)), Math.ceil(height / CELL)];
  return { w, h, front: new Float32Array(w * h).fill(-9), top: new Float32Array(w * h).fill(-9), label: new Int16Array(w * h).fill(-1), sure: new Float32Array(w * h) };
});
onWalls(frames, 0.012, skip, (n, along, y, front, ci, u, v) => {
  const g = grids[n];
  const k = Math.min(g.h - 1, Math.floor(y / CELL)) * g.w + Math.min(g.w - 1, Math.floor(along / CELL));
  g.top[k] = Math.max(g.top[k], front);
  const photo = labels.photos[fileOf[ci]];
  if (!photo) return;
  if (front < g.front[k]) return;
  const at = photo.at + Math.max(0, Math.min(photo.h - 1, Math.floor(v * photo.h))) * photo.w + Math.max(0, Math.min(photo.w - 1, Math.floor(u * photo.w)));
  g.front[k] = front;
  g.label[k] = bytes[at];
  g.sure[k] = bytes[at + photo.w * photo.h] / 255;
});

/** The rectangle of `score` (w x h) with the largest sum: { sum, x0, x1, y0, y1 } (ends not included). */
function bestRectangle(score, w, h) {
  let best = { sum: 0 };
  const rows = new Float32Array(w);
  for (let y0 = 0; y0 < h; y0++) {
    rows.fill(0);
    for (let y1 = y0; y1 < h; y1++) {
      let sum = 0;
      let from = 0;
      for (let x = 0; x < w; x++) {
        rows[x] += score[y1 * w + x];
        if (sum <= 0) {
          sum = 0;
          from = x;
        }
        sum += rows[x];
        if (sum > best.sum) best = { sum, x0: from, x1: x + 1, y0, y1: y1 + 1 };
      }
    }
  }
  return best;
}

/** What the vision model saw, on `frames` ([{ wall, kind, from, to, low, high }] in m). A file that cannot be read is as none:
 * the list is then made of the photos' labels alone. */
let look = null;
try {
  if (lookFile && fs.existsSync(lookFile)) look = json(lookFile);
} catch (error) {
  console.log('what the model saw cannot be read:', error.message);
}
const seenThings = openingsOn(frames, (look?.walls || []).flatMap((list, n) => {
  const f = look.frames?.[n];
  if (!f || !Array.isArray(list)) return [];
  const at = s => [f.x + f.ux * s, f.z + f.uz * s];
  return list.filter(o => o?.label && [o.from, o.to, o.low, o.high].every(Number.isFinite)).map(({ label, from, to, low, high }) => ({ kind: label, a: at(from), b: at(to), low, high }));
}));

/** Flush with the wall (m), or a recess at least so deep; seen this much of it at least; and this near to the floor, the
 * ceiling or the wall's end it goes on to there. */
const FLUSH = 0.25;
const RECESS = 0.08;
const SEEN = 0.55;
const TO_END = 0.35;
/** ... and a curtain or window goes on at most so far (m) past what the photos' labels know of it. */
const WIDER = 0.6;
/** Small things and an air conditioner: what the app knows them as (it finds their outline in the box), and their largest
 * size (m). */
const SMALL = {
  'switch or socket': ['thing', 0.45],
  ornament: ['thing', 1.6],
  'air conditioner': ['air', 1.8]
};
const areaOf = o => Math.max(0, o.to - o.from) * Math.max(0, o.high - o.low);
const shared = (a, b) => areaOf({ from: Math.max(a.from, b.from), to: Math.min(a.to, b.to), low: Math.max(a.low, b.low), high: Math.min(a.high, b.high) });

/** The things of wall `n` that are no plain wall by what the vision model saw and the scan's shape agrees with, beside
 * those already `known`: [{ kind, from, to, low, high }]. */
function lookedOn(n, wallAt, known) {
  const f = frames[n];
  const g = grids[n];
  const all = seenThings.filter(o => o.wall === n).map(o => {
    const [from, to, low, high] = [Math.max(0, o.from), Math.min(f.length, o.to), Math.max(0, o.low), Math.min(height, o.high)];
    const fronts = [];
    let cells = 0;
    for (let y = Math.floor(low / CELL); y < Math.min(g.h, high / CELL); y++) {
      for (let x = Math.floor(from / CELL); x < Math.min(g.w, to / CELL); x++) {
        cells++;
        if (g.top[y * g.w + x] > -5) fronts.push(g.top[y * g.w + x]);
      }
    }
    const seen = fronts.length / Math.max(1, cells);
    const proud = middle(fronts) - wallAt;
    if (process.env.SHOW) console.log('looked', f.slot, n, o.kind, [from, to, low, high].map(v => v.toFixed(2)).join(' '), 'seen', seen.toFixed(2), 'proud', proud.toFixed(2));
    return { kind: o.kind, from, to, low, high, seen, proud };
  });
  const toEnds = o => ({ ...o, low: o.low < TO_END ? 0 : o.low, high: o.high > height - TO_END ? height : o.high });
  const fits = (o, { wide, high }) => o.to - o.from >= wide[0] && o.to - o.from <= wide[1] && o.high - o.low >= high[0] && o.high - o.low <= high[1];
  // (one it knows as curtain or window too, only wider or higher: things before it hid part of it from the labels)
  for (const o of all) {
    const same = known.find(k => k.kind === o.kind && (o.kind === 'curtain' || o.kind === 'window') && shared(k, o) > 0.6 * areaOf(o) && shared(k, o) > 0.8 * areaOf(k));
    if (!same || o.seen < SEEN) continue;
    if (same.from - o.from < WIDER) same.from = Math.min(same.from, o.from);
    if (o.to - same.to < WIDER) same.to = Math.max(same.to, o.to);
  }
  const out = [];
  const free = o => [...known, ...out].every(k => k.kind === 'pipe' || shared(k, o) < 0.3 * Math.min(areaOf(o), areaOf(k)));
  for (const o of all) {
    if (o.kind !== 'cabinet' || o.seen < SEEN || Math.abs(o.proud) > FLUSH) continue;
    const whole = toEnds(o);
    if (whole.from < TO_END / 2) whole.from = 0;
    if (whole.to > f.length - TO_END / 2) whole.to = f.length;
    if (whole.to - whole.from > 0.4 && whole.high - whole.low > 0.4) out.push(whole);
  }
  for (const o of all) {
    const whole = toEnds(o);
    if (o.kind === 'door' && o.seen >= SEEN && Math.abs(o.proud) < FLUSH && whole.low === 0 && fits(whole, KINDS.door) && free(whole)) out.push(whole);
    if (o.kind === 'shelf niche' && o.seen >= 0.4 && o.proud < -RECESS && o.to - o.from > 0.3 && o.high - o.low > 0.25 && free(whole)) out.push({ ...whole, kind: 'niche' });
    if ((o.kind === 'window' || o.kind === 'curtain') && o.seen >= SEEN && fits(o, KINDS[o.kind]) && free(o)) out.push(o);
    if (o.kind === 'picture' && o.seen >= SEEN && Math.abs(o.proud) < FLUSH && fits(o, KINDS.picture) && free(o)) out.push(o);
    if (o.kind === 'television' && o.seen >= SEEN && Math.abs(o.proud) < FLUSH && fits(o, KINDS.picture) && free(o)) out.push({ ...o, kind: 'picture' });
  }
  // a window's box that goes on below the window itself, where the wall is set back: the shelves under it
  for (const o of all.filter(o => o.kind === 'window')) {
    const over = known.find(k => k.kind === 'window' && k.low - o.low > 0.3 && Math.min(k.to, o.to) - Math.max(k.from, o.from) > 0.7 * (o.to - o.from));
    if (!over) continue;
    const under = toEnds({ kind: 'niche', from: Math.min(o.from, over.from), to: Math.max(o.to, over.to), low: o.low, high: over.low });
    const fronts = [];
    for (let y = Math.floor(under.low / CELL); y < under.high / CELL; y++) for (let x = Math.floor(under.from / CELL); x < Math.min(g.w, under.to / CELL); x++) if (g.top[y * g.w + x] > -5) fronts.push(g.top[y * g.w + x]);
    if (fronts.length > 100 && middle(fronts) - wallAt < -RECESS && free(under)) out.push(under);
  }
  for (const o of all) {
    const [kind, most] = SMALL[o.kind] || [];
    // (on a door or in a window it is left with that; a curtain's or shelf's box goes past it)
    if (!kind || Math.max(o.to - o.from, o.high - o.low) > most) continue;
    if ([...known, ...out].some(k => k.kind !== 'picture' && k.kind !== 'pipe' && shared(k, o) > (k.kind === kind ? 0.3 : 0.7) * areaOf(o))) continue;
    // (a carving's middle may be known as a picture)
    for (const list of [known, out]) for (let i = list.length - 1; i >= 0; i--) if (list[i].kind === 'picture' && shared(list[i], o) > 0.6 * areaOf(list[i])) list.splice(i, 1);
    if (![...known, ...out].some(k => k.kind === 'picture' && shared(k, o) > 0.5 * areaOf(o))) out.push({ ...o, kind });
  }
  for (const o of all) {
    if (o.kind !== 'pipe') continue;
    const whole = toEnds(o);
    if ([...known, ...out].every(k => shared(k, whole) < 0.5 * areaOf(whole))) out.push(whole);
  }
  return out;
}

const openings = [];
frames.forEach((f, n) => {
  const known = [];
  // (cells of 4 cm are enough for looking: the app finds the exact edges in the colours)
  const S = 2;
  const g = grids[n];
  const [w, h] = [Math.ceil(g.w / S), Math.ceil(g.h / S)];
  const taken = new Uint8Array(w * h);
  const wallAt = middle(Array.from(g.front.keys()).filter(k => g.label[k] >= 0 && plain[g.label[k]]).map(k => g.front[k]));
  for (const [kind, rule] of Object.entries(KINDS)) {
    const looked = new Uint8Array(w * h);
    const own = new Float32Array(w * h);      // how much of it is this kind,
    const other = new Float32Array(w * h);    // plain wall,
    const some = new Float32Array(w * h);     // and seen at all (0..1)
    for (let y = 0; y < g.h; y++) {
      for (let x = 0; x < g.w; x++) {
        const k = y * g.w + x;
        if (g.label[k] < 0) continue;
        const c = Math.floor(y / S) * w + Math.floor(x / S);
        some[c] += 1 / S / S;
        if (kindOf[g.label[k]] === kind && g.sure[k] >= rule.sure) own[c] += 1 / S / S;
        else if (plain[g.label[k]]) other[c] += 1 / S / S;
      }
    }
    const drawn = own.slice();
    const parts = [];
    for (let turn = 0; turn < 8; turn++) {
      const score = own.map((v, c) => (taken[c] || looked[c] ? -1 : v - other[c] - (kind === 'door' ? -0.4 : 0.6) * (some[c] - v - other[c]) - 0.15 * (1 - Math.min(1, some[c]))));
      const r = bestRectangle(score, w, h);
      if (!(r.sum > 12)) break;
      let [mine, wall, seen] = [0, 0, 0];
      for (let y = r.y0; y < r.y1; y++) {
        for (let x = r.x0; x < r.x1; x++) {
          mine += own[y * w + x];
          wall += other[y * w + x];
          seen += some[y * w + x];
          looked[y * w + x] = 1;
        }
      }
      let [from, to, low, high] = [r.x0, r.x1, r.y0, r.y1].map(v => v * S * CELL);
      // a curtain is as wide as it is along its rail: things before it hide some of it lower down
      if (kind === 'curtain' && to - from >= rule.wide[0]) {
        const rail = Math.max(r.y0, r.y1 - Math.round(RAIL / S / CELL));
        const hangs = x => {
          let [curtain, all] = [0, 0];
          for (let y = rail; y < r.y1; y++) { curtain += drawn[y * w + x]; all += some[y * w + x]; }
          return all > 0.3 * (r.y1 - rail) && curtain >= 0.5 * all;
        };
        for (const way of [-1, 1]) {
          for (let x = way < 0 ? r.x0 - 1 : r.x1, miss = 0; x >= 0 && x < w && miss < 3; x += way) {
            if (!hangs(x)) miss++;
            else {
              miss = 0;
              if (way < 0) from = x * S * CELL;
              else to = (x + 1) * S * CELL;
            }
          }
        }
      }
      // what lies under a curtain or door that is no wall hides the rest of it: it goes down to the floor
      if (kind !== 'picture' && kind !== 'window') {
        let [bare, all] = [0, 1e-6];
        for (let y = 0; y < r.y0; y++) for (let x = r.x0; x < r.x1; x++) { bare += other[y * w + x]; all++; }
        // (and nothing hangs down to just above it)
        if (low < (kind === 'curtain' ? 0.6 : 0.12) || (low < 1.1 && bare / all < 0.35)) low = 0;
      }
      const fits = to - from >= rule.wide[0] && to - from <= rule.wide[1] && high - low >= rule.high[0] && high - low <= rule.high[1] && (kind !== 'door' || low === 0);
      const fronts = [];
      for (let y = r.y0 * S; y < Math.min(g.h, r.y1 * S); y++) {
        for (let x = r.x0 * S; x < Math.min(g.w, r.x1 * S); x++) if (g.label[y * g.w + x] >= 0 && kindOf[g.label[y * g.w + x]] === kind) fronts.push(g.front[y * g.w + x]);
      }
      const proud = middle(fronts) - wallAt;
      if (process.env.SHOW) console.log('proud', proud.toFixed(2), f.slot, n, kind, fits && mine >= rule.full * seen ? 'YES' : 'no', [from, to, low, high].map(v => v.toFixed(2)).join(' '), 'full', (mine / seen).toFixed(2), 'wall', (wall / seen).toFixed(2));
      if (kind === 'curtain' && mine >= PART_FULL * seen) parts.push({ from, to, low: r.y0 * S * CELL, high });
      if (!fits || mine < rule.full * seen || proud > (PROUD[kind] ?? 9)) continue;
      for (let y = Math.round(low / S / CELL); y < r.y1; y++) for (let x = Math.round(from / S / CELL); x < Math.min(w, Math.round(to / S / CELL)); x++) taken[y * w + x] = 1;
      known.push({ kind, from, to: Math.min(f.length, to), low, high: Math.min(height, high) });
    }
    // a curtain hangs straight down from one rail: as high as the highest of its parts, and as wide as all of them
    for (const one of known.filter(k => k.kind === kind && kind === 'curtain')) {
      const all = { ...one };
      for (let more = true; more;) {
        more = false;
        for (const o of parts) {
          if (o.from >= all.from && o.to <= all.to && o.high <= all.high) continue;
          if (Math.min(all.to, o.to) - Math.max(all.from, o.from) < PART_SHARED[0] || Math.min(all.high, o.high) - Math.max(all.low, o.low) < PART_SHARED[1]) continue;
          Object.assign(all, { from: Math.min(all.from, o.from), to: Math.min(f.length, Math.max(all.to, o.to)), high: Math.min(height, Math.max(all.high, o.high)) });
          more = true;
        }
      }
      // (not over what is something else)
      if (known.every(k => k === one || shared(k, all) <= shared(k, one) + 0.1 * areaOf(k))) Object.assign(one, all);
    }
  }
  const surface = middle(Array.from(g.top).filter(v => v > -5));
  const looked = lookedOn(n, Number.isFinite(wallAt) && wallAt ? wallAt : surface, known);
  // (a wall that is a cabinet has no other doors)
  const cabinets = looked.filter(o => o.kind === 'cabinet');
  const on = s => [f.x + f.ux * s, f.z + f.uz * s].map(v => Math.round(v * 1000) / 1000);
  for (const { kind, from, to, low, high } of [...known.filter(k => k.kind !== 'door' || cabinets.every(c => shared(c, k) < 0.7 * areaOf(k))), ...looked]) {
    openings.push({ kind, a: on(from), b: on(to), low: Math.round(low * 100) / 100, high: Math.round(high * 100) / 100 });
  }
});
fs.writeFileSync(outFile, JSON.stringify(openings));
console.log(`${openings.length} openings: ${openings.map(o => `${o.kind} ${Math.hypot(o.b[0] - o.a[0], o.b[1] - o.a[1]).toFixed(1)} x ${(o.high - o.low).toFixed(1)}`).join(', ')}`);
