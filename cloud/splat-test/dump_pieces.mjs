// Temporary test: the furniture pieces of one viewer folder, cut out with the app's own code, as JSON for simplify_pieces.py
import fs from 'node:fs';
import path from 'node:path';
import { parseScanMeshBinary } from '../../apps/ecommerce/src/features/scanspace/core/scanMeshBinary.js';
import { segmentScanObjects, trimScanShards, wallBulges } from '../../apps/ecommerce/src/features/scanspace/core/scanObjects.js';

const dir = process.argv[2];
const preview = JSON.parse(fs.readFileSync(path.join(dir, 'room-preview.json'), 'utf8'));
const header = fs.existsSync(path.join(dir, 'header.json')) ? JSON.parse(fs.readFileSync(path.join(dir, 'header.json'), 'utf8')) : null;
const manifest = preview.metadata.scanMesh;
const parsed = parseScanMeshBinary(fs.readFileSync(path.join(dir, 'mesh.bin')), manifest);
// what the app takes off the scan's torn edges before it draws it: gone on screen, so the hole fill must fill there
const before = parsed.chunks.map(c => c.indices);
trimScanShards(parsed.chunks);
const trimmed = [];
parsed.chunks.forEach((c, ci) => {
  const A = before[ci], B = c.indices;
  let j = 0;
  for (let i = 0; i < A.length; i += 3) {
    if (j < B.length && A[i] === B[j] && A[i + 1] === B[j + 1] && A[i + 2] === B[j + 2]) j += 3;
    else trimmed.push([ci, A[i], A[i + 1], A[i + 2]]);
  }
});
const ceilingHeight = Number(preview.ceiling_height_m || header?.ceilingHeight) || 2.6;
const polygon = preview.metadata?.floorPolygon || header?.polygon || [];
const labels = process.argv[4] ? JSON.parse(fs.readFileSync(process.argv[4], 'utf8')) : null;
const found = segmentScanObjects(parsed.chunks, polygon, ceilingHeight, labels);
const out = found.objects.map(o => {
  // triangles as [chunk index, local vertex a, b, c]
  const flat = parts => parts.flatMap(p => Array.from(p.triangles, t => {
    const I = parsed.chunks[p.chunk].indices;
    return [p.chunk, I[t * 3], I[t * 3 + 1], I[t * 3 + 2]];
  }));
  // own: the piece itself; under: what is hidden with it when it moves (floor under it, bits of wall behind it)
  // loose: bits dropped from the piece (spikes, sheets, specks): never drawn, in place or moved
  return { id: o.id, scanOrigin: o.scanOrigin, dimensions: o.dimensions, tris: flat(found.triangles.get(o.id) || []), underTris: flat(found.under.get(o.id) || []), looseTris: flat(found.loose?.get(o.id) || []) };
});
// the app also hides loose scraps that are no piece's (now and then a bit of good wall among them): filled behind too
const flatAll = parts => parts.flatMap(p => Array.from(p.triangles, t => {
  const I = parsed.chunks[p.chunk].indices;
  return [p.chunk, I[t * 3], I[t * 3 + 1], I[t * 3 + 2]];
}));
for (const [id, parts] of found.loose || []) if (!found.objects.some(o => o.id === id)) trimmed.push(...flatAll(parts));
// the wall where it swells out into the furniture against it: the app cuts it away before anything moves, so it is
// filled behind like a hole
const drawnOff = parsed.chunks.map(c => new Uint8Array(c.indices.length / 3));
for (const m of [found.triangles, found.loose]) if (m) for (const parts of m.values()) for (const p of parts) for (const t of p.triangles) drawnOff[p.chunk][t] = 1;
const swelling = flatAll(wallBulges(parsed.chunks, polygon, drawnOff, found.objects.filter(o => o.scanOrigin && o.dimensions)));
fs.writeFileSync(process.argv[3], JSON.stringify({ ceilingHeight, trimmed, swelling, chunks: manifest.keyframes.map(k => ({ textureFile: k.textureFile, vertexOffset: k.vertexOffset, vertexCount: k.vertexCount, colorGain: k.colorGain })), pieces: out }));
console.log(out.map(o => `${o.id} ${o.tris.length} tris (+${o.underTris.length} under) ${JSON.stringify(o.dimensions)}`).join('\n'));
if (process.env.UNDER) for (const o of found.objects) { const n = k => (found[k].get(o.id) || []).reduce((s, p) => s + p.triangles.length, 0); console.log('UNDER', o.id, 'own', n('triangles'), 'under', n('under')); }
if (process.env.LEFTOVERS) console.log('leftovers', JSON.stringify(found.leftovers.filter(l => l.tris > 300)));
