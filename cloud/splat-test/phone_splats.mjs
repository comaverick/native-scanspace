// The crisp furniture as one small file for the phone (splats/crisp.bin, see scanSplats.js): only the splats the laptop
// viewer draws, with the piece each belongs to, and the scraps of the scanned surface they replace. The pieces are cut and
// judged by the app's own code, as scripts/preview-scan.mjs does it. Last step after pack_splats.py.
// usage: node phone_splats.mjs <scan dir> [out file, default <scan dir>/splats/crisp.bin]
import fs from 'node:fs';
import path from 'node:path';
import { parseScanMeshBinary } from '../../apps/ecommerce/src/features/scanspace/core/scanMeshBinary.js';
import { segmentScanObjects, strayBits, trimScanShards } from '../../apps/ecommerce/src/features/scanspace/core/scanObjects.js';
import { findScanFloor, trianglesOf } from '../../apps/ecommerce/src/features/scanspace/core/scanFloor.js';
import { applyRegroup, keepWallBits, thingsOnTop } from '../../apps/ecommerce/src/features/scanspace/core/pieceLayout.js';
import { createSplatViews, dropWallBits, packSplats, photosPerPiece, readSplats, SPLAT_MAX_UNSEEN, SPLAT_MIN_PHOTOS, splatOwners, splatsHold, splatsUnseen, standingInSpots } from '../../apps/ecommerce/src/features/scanspace/components/scanSplats.js';

const [dir, to = path.join(process.argv[2], 'splats', 'crisp.bin')] = process.argv.slice(2);
const read = file => (fs.existsSync(path.join(dir, file)) ? JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) : null);
const preview = read('room-preview.json');
const header = read('header.json');
const { chunks } = parseScanMeshBinary(fs.readFileSync(path.join(dir, 'mesh.bin')), preview.metadata.scanMesh);
trimScanShards(chunks);
const ceiling = Number(preview.ceiling_height_m || header?.ceilingHeight) || 2.6;
const polygon = preview.metadata?.floorPolygon || header?.polygon || [];
const found = segmentScanObjects(chunks, polygon, ceiling, read('rebuilt/photo_labels.json'));
const regroup = read('rebuilt/regroup.json');
keepWallBits(found, chunks);
if (regroup) {
  applyRegroup(found, chunks, regroup);
  thingsOnTop(found, chunks, polygon, ceiling);
}

const lists = [...found.triangles.values(), ...(found.loose?.values() || []), ...(found.extra?.values() || [])];
const ground = findScanFloor(chunks, polygon, trianglesOf(chunks, lists)).height;
/** What the scan's surface leaves of these pieces: loose bits in their spots, and whatever stands in them. */
function scrapsOf(items) {
  const hidden = chunks.map(c => new Uint8Array(c.indices.length / 3));
  for (const parts of [...found.triangles.values(), ...(found.loose?.values() || [])]) for (const part of parts) for (const t of part.triangles) hidden[part.chunk][t] = 1;
  const scraps = chunks.map(c => new Uint8Array(c.indices.length / 3));
  for (const part of strayBits(chunks, hidden, items, { keepFlush: false })) for (const t of part.triangles) scraps[part.chunk][t] = 1;
  standingInSpots(chunks, items, polygon, ground, ceiling).forEach((l, c) => { for (const t of l) if (!hidden[c][t]) scraps[c][t] = 1; });
  return scraps;
}

const file = fs.readFileSync(path.join(dir, 'splats/room.splats'));
const splats = readSplats(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
const ids = [...found.triangles.keys()].slice(0, 64);
const all = new Map(ids.map(id => [id, [...found.triangles.get(id), ...(found.loose?.get(id) || []), ...(found.extra?.get(id) || [])]]));
const { owners, loose } = splatOwners(splats, chunks, ids, all, polygon, ground, ceiling, scrapsOf(found.objects));
const photos = photosPerPiece(splats, owners, ids.length);
const held = splatsHold(splats, owners, ids.length);
const views = read('splats/views.json');
const unseen = views ? splatsUnseen(createSplatViews(views, splats, owners, ids.length), ids.length, polygon) : ids.map(() => 0);
const drawn = ids.map((_, n) => photos[n] >= SPLAT_MIN_PHOTOS && held[n].holds && unseen[n] <= SPLAT_MAX_UNSEEN);
dropWallBits(splats, owners, loose, polygon);
for (let i = 0; i < owners.length; i++) if (owners[i] && !drawn[owners[i] - 1]) owners[i] = 0;
const scraps = scrapsOf(found.objects.filter(o => drawn[ids.indexOf(o.scanSourceId)]));
const hide = scraps.flatMap((l, c) => Array.from(l.keys()).filter(t => l[t]).map(t => [c, ...chunks[c].indices.subarray(t * 3, t * 3 + 3)]));
const out = packSplats(splats, owners, ids, hide);
fs.writeFileSync(to, out);
console.log(`${to}: ${(out.length / 1e6).toFixed(2)} MB, ${owners.reduce((n, o) => n + (o ? 1 : 0), 0)} splats, ${drawn.filter(Boolean).length} of ${ids.length} pieces crisp, ${hide.length} scraps hidden`);
console.log(JSON.stringify({ splats: owners.reduce((n, o) => n + (o ? 1 : 0), 0), crisp: drawn.filter(Boolean).length, of: ids.length }));
