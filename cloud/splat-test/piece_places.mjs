// Where a room's furniture pieces are, for repair_furniture.py: the pieces as the viewer shows them (cut by the app's own
// code, then rebuilt/photo_labels.json and rebuilt/regroup.json), each with points on its scanned surface and whether the
// viewer draws it by its splats at all (`crisp`: the app's own judgement, from the room's packed splats) and how far those
// reach out of its box (`more`, m: the scanned surface and the splats can lie some cm apart).
// usage: node piece_places.mjs <scan dir> <out.json> [folder of room.splats and views.json, default <scan dir>/splats]
import fs from 'node:fs';
import path from 'node:path';
import { parseScanMeshBinary } from '../../apps/ecommerce/src/features/scanspace/core/scanMeshBinary.js';
import { segmentScanObjects, trimScanShards } from '../../apps/ecommerce/src/features/scanspace/core/scanObjects.js';
import { findScanFloor } from '../../apps/ecommerce/src/features/scanspace/core/scanFloor.js';
import { createSplatViews, photosPerPiece, readSplats, splatOwners, splatsHold, splatsUnseen } from '../../apps/ecommerce/src/features/scanspace/components/scanSplats.js';

const [dir, to, packed = path.join(dir, 'splats')] = process.argv.slice(2);
const read = file => (fs.existsSync(path.join(dir, file)) ? JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) : null);
const preview = read('room-preview.json');
const header = read('header.json');
const { chunks } = parseScanMeshBinary(fs.readFileSync(path.join(dir, 'mesh.bin')), preview.metadata.scanMesh);
trimScanShards(chunks);
const ceilingHeight = Number(preview.ceiling_height_m || header?.ceilingHeight) || 2.6;
const polygon = preview.metadata?.floorPolygon || header?.polygon || [];
const found = segmentScanObjects(chunks, polygon, ceilingHeight, read('rebuilt/photo_labels.json'));
const MOST = 1500;
const some = list => list.filter((_, i) => i % Math.ceil(list.length / MOST) === 0);
const middle = (ci, a, b, c) => [0, 1, 2].map(k => +((chunks[ci].positions[a * 3 + k] + chunks[ci].positions[b * 3 + k] + chunks[ci].positions[c * 3 + k]) / 3).toFixed(3));
const again = read('rebuilt/regroup.json');
const triangleAt = new Map();
const grouped = tris => {
  const by = new Map();
  for (const [c, ...corners] of tris) {
    if (!chunks[c]) continue;
    if (!triangleAt.has(c)) {
      const I = chunks[c].indices;
      triangleAt.set(c, new Map(Array.from({ length: I.length / 3 }, (_, t) => [`${I[t * 3]},${I[t * 3 + 1]},${I[t * 3 + 2]}`, t])));
    }
    const t = triangleAt.get(c).get(corners.join(','));
    if (t === undefined) continue;
    if (!by.has(c)) by.set(c, []);
    by.get(c).push(t);
  }
  return [...by].map(([chunk, triangles]) => ({ chunk, triangles }));
};
const pieces = new Map(found.objects.map(o => [o.id, { id: o.id, at: o.scanOrigin, size: o.dimensions, parts: found.triangles.get(o.id) || [], extra: found.loose?.get(o.id) || [] }]));
if (again) {
  if (again.replace) pieces.clear();
  for (const [id, g] of Object.entries(again.pieces)) {
    if (!g) pieces.delete(id);
    else pieces.set(id, { id, at: g.scanOrigin, size: g.dimensions, parts: grouped(g.tris), extra: grouped(g.extra || []) });
  }
}
const list = [...pieces.values()].filter(p => p.parts.length);

// (as scripts/preview-scan.mjs judges them: SPLAT_MIN_PHOTOS and SPLAT_MAX_UNSEEN there)
if (fs.existsSync(path.join(packed, 'room.splats'))) {
  const file = fs.readFileSync(path.join(packed, 'room.splats'));
  const splats = readSplats(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
  const taken = chunks.map(c => new Uint8Array(c.indices.length / 3));
  for (const p of list) for (const part of [...p.parts, ...p.extra]) for (const t of part.triangles) taken[part.chunk][t] = 1;
  const ids = list.map(p => p.id);
  const { owners } = splatOwners(splats, chunks, ids, new Map(list.map(p => [p.id, [...p.parts, ...p.extra]])), polygon, findScanFloor(chunks, polygon, taken).height, ceilingHeight);
  const photos = photosPerPiece(splats, owners, ids.length);
  const held = splatsHold(splats, owners, ids.length);
  const unseen = splatsUnseen(createSplatViews(JSON.parse(fs.readFileSync(path.join(packed, 'views.json'), 'utf8')), splats, owners, ids.length), ids.length, polygon);
  list.forEach((p, n) => { p.crisp = photos[n] >= 6 && held[n].holds && unseen[n] <= 0.35; });
  list.forEach((p, n) => {
    const [c, s] = [Math.cos(p.at.rotation), Math.sin(p.at.rotation)];
    const out = [];
    for (let i = 0; i < splats.n; i++) {
      if (owners[i] !== n + 1 || splats.colours[i * 4 + 3] < 100) continue;
      const [x, z] = [splats.places[i * 3] - p.at.x, splats.places[i * 3 + 2] - p.at.z];
      out.push(Math.max(Math.abs(x * c - z * s) - p.size.width / 2, Math.abs(x * s + z * c) - p.size.depth / 2, splats.places[i * 3 + 1] - p.size.height));
    }
    p.more = +Math.min(0.2, Math.max(0.02, out.sort((a, b) => a - b)[Math.floor(out.length * 0.95)] ?? 0)).toFixed(3);      // (all but the last 5%: strays)
  });
  console.log('more:', list.map(p => p.more).join(' '));
  console.log('crisp:', JSON.stringify(list.flatMap((p, n) => (p.crisp ? [n] : []))), 'photos:', photos.join(' '), 'badly covered:', unseen.map(v => v.toFixed(2)).join(' '));
}
const points = p => some(p.parts.flatMap(({ chunk, triangles }) => Array.from(triangles, t => middle(chunk, ...chunks[chunk].indices.subarray(t * 3, t * 3 + 3)))));
fs.writeFileSync(to, JSON.stringify({ polygon, ceilingHeight, pieces: list.map(({ id, at, size, crisp, more, ...p }) => ({ id, at, size, crisp, more, points: points(p) })) }));
