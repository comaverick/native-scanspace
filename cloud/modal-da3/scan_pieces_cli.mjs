// Finds the movable pieces of a finished cloud mesh, the same way the app does, for the filled-surfaces step.
// node scan_pieces_cli.mjs --mesh mesh_da3.bin --manifest manifest_da3.json --polygon '[[x,z],...]' --ceiling 2.7
//   --core-dir /opt/scanspace/core --out pieces.json
// Writes { objects: [{id, dims, origin}], pieces: [[triangle, ...]], under: [[triangle, ...]] } with triangles
// numbered across the whole mesh.
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, v, i, all) => (v.startsWith('--') ? [...acc, [v.slice(2), all[i + 1]]] : acc), []));
const coreDir = args['core-dir'];
const { parseScanMeshBinary } = await import(pathToFileURL(path.join(coreDir, 'scanMeshBinary.js')).href);
const { segmentScanObjects } = await import(pathToFileURL(path.join(coreDir, 'scanObjects.js')).href);

const manifest = JSON.parse(await fs.readFile(args.manifest, 'utf8'));
const bytes = await fs.readFile(args.mesh);
const parsed = parseScanMeshBinary(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), manifest);
const polygon = JSON.parse(args.polygon).map(([x, z]) => ({ x, z }));
const found = segmentScanObjects(parsed.chunks, polygon, Number(args.ceiling));
// Chunks are the keyframes the parser kept, in order
const kept = manifest.keyframes.filter(k => (Number(k.vertexCount) || 0) >= 3 && (Number(k.indexCount) || 0) >= 3);
const base = kept.map(k => (Number(k.indexOffset) || 0) / 3);
const flat = parts => parts.flatMap(part => Array.from(part.triangles, t => base[part.chunk] + t));
const out = {
  objects: found.objects.map(o => ({ id: o.id, dims: o.dimensions, origin: o.scanOrigin })),
  pieces: found.objects.map(o => flat(found.triangles.get(o.id) || [])),
  under: found.objects.map(o => flat(found.under.get(o.id) || []))
};
await fs.writeFile(args.out, JSON.stringify(out));
console.log(JSON.stringify({ pieces: out.objects.length }));
