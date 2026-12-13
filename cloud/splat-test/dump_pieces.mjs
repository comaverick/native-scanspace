// Temporary test: the furniture pieces of one viewer folder, cut out with the app's own code, as JSON for simplify_pieces.py
import fs from 'node:fs';
import path from 'node:path';
import { parseScanMeshBinary } from '../../src/features/scanspace/core/scanMeshBinary.js';
import { segmentScanObjects, trimScanShards } from '../../src/features/scanspace/core/scanObjects.js';

const dir = process.argv[2];
const preview = JSON.parse(fs.readFileSync(path.join(dir, 'room-preview.json'), 'utf8'));
const header = fs.existsSync(path.join(dir, 'header.json')) ? JSON.parse(fs.readFileSync(path.join(dir, 'header.json'), 'utf8')) : null;
const manifest = preview.metadata.scanMesh;
const parsed = parseScanMeshBinary(fs.readFileSync(path.join(dir, 'mesh.bin')), manifest);
trimScanShards(parsed.chunks);
const ceilingHeight = Number(preview.ceiling_height_m || header?.ceilingHeight) || 2.6;
const polygon = preview.metadata?.floorPolygon || header?.polygon || [];
const found = segmentScanObjects(parsed.chunks, polygon, ceilingHeight, null);
const out = found.objects.map(o => {
  const parts = [...(found.triangles.get(o.id) || []), ...(found.under.get(o.id) || [])];
  return {
    id: o.id, scanOrigin: o.scanOrigin, dimensions: o.dimensions,
    // triangles as [chunk index, local vertex a, b, c]
    tris: parts.flatMap(p => Array.from(p.triangles, t => {
      const I = parsed.chunks[p.chunk].indices;
      return [p.chunk, I[t * 3], I[t * 3 + 1], I[t * 3 + 2]];
    })),
  };
});
fs.writeFileSync(process.argv[3], JSON.stringify({ ceilingHeight, chunks: manifest.keyframes.map(k => ({ textureFile: k.textureFile, vertexOffset: k.vertexOffset, vertexCount: k.vertexCount, colorGain: k.colorGain })), pieces: out }));
console.log(out.map(o => `${o.id} ${o.tris.length} tris ${JSON.stringify(o.dimensions)}`).join('\n'));
