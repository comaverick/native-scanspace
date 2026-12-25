// Where the doors, windows, curtains and pictures are in the walls, from what the photos show there: the app leaves them
// as they are when a wall is painted. Uses the app's own code for the walls (inner ones too) and the pieces.
// usage: wall_openings.mjs photos <scan dir> <out.json>              the photos that show the walls, most of them first
//        wall_openings.mjs find <scan dir> <labels.json> <out.json> [photo_labels.json] [regroup.json]
//   labels.json: { names: { id: name }, photos: { file: { w, h, at } } }, beside it labels.bin: at each `at` w x h bytes
//   of what each spot is and w x h bytes of how sure (0..255), rows from the top
import fs from 'node:fs';
import path from 'node:path';
import { parseScanMeshBinary } from '../../apps/ecommerce/src/features/scanspace/core/scanMeshBinary.js';
import { applyRegroup, dragOutline, keepWallBits } from '../../apps/ecommerce/src/features/scanspace/core/pieceLayout.js';
import { segmentScanObjects, trimScanShards } from '../../apps/ecommerce/src/features/scanspace/core/scanObjects.js';
import { wallFrames } from '../../apps/ecommerce/src/features/scanspace/core/wallPaint.js';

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

const [labelsFile, outFile, outlinesFile, regroupFile] = rest;
const labels = json(labelsFile);
const bytes = fs.readFileSync(labelsFile.replace(/\.json$/, '.bin'));
const found = segmentScanObjects(chunks, polygon, height, outlinesFile && fs.existsSync(outlinesFile) ? json(outlinesFile) : null);
keepWallBits(found, chunks);
if (regroupFile && fs.existsSync(regroupFile)) applyRegroup(found, chunks, json(regroupFile));
const skip = chunks.map(c => new Uint8Array(c.indices.length / 3));
for (const m of [found.triangles, found.loose, found.extra]) if (m) for (const parts of m.values()) for (const p of parts) for (const t of p.triangles) skip[p.chunk][t] = 1;
const frames = wallFrames(dragOutline(polygon, chunks, found), polygon);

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
const CELL = 0.02;
const grids = frames.map(f => {
  const [w, h] = [Math.max(1, Math.ceil(f.length / CELL)), Math.ceil(height / CELL)];
  return { w, h, front: new Float32Array(w * h).fill(-9), label: new Int16Array(w * h).fill(-1), sure: new Float32Array(w * h) };
});
onWalls(frames, 0.012, skip, (n, along, y, front, ci, u, v) => {
  const photo = labels.photos[fileOf[ci]];
  if (!photo) return;
  const g = grids[n];
  const k = Math.min(g.h - 1, Math.floor(y / CELL)) * g.w + Math.min(g.w - 1, Math.floor(along / CELL));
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

const openings = [];
frames.forEach((f, n) => {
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
      if (!fits || mine < rule.full * seen || proud > (PROUD[kind] ?? 9)) continue;
      for (let y = Math.round(low / S / CELL); y < r.y1; y++) for (let x = Math.round(from / S / CELL); x < Math.min(w, Math.round(to / S / CELL)); x++) taken[y * w + x] = 1;
      const on = s => [f.x + f.ux * s, f.z + f.uz * s].map(v => Math.round(v * 1000) / 1000);
      openings.push({ kind, a: on(from), b: on(Math.min(f.length, to)), low: Math.round(low * 100) / 100, high: Math.round(Math.min(height, high) * 100) / 100 });
    }
  }
});
fs.writeFileSync(outFile, JSON.stringify(openings));
console.log(`${openings.length} openings: ${openings.map(o => `${o.kind} ${Math.hypot(o.b[0] - o.a[0], o.b[1] - o.a[1]).toFixed(1)} x ${(o.high - o.low).toFixed(1)}`).join(', ')}`);
