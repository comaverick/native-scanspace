#!/usr/bin/env node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODEL_HEIGHT = 392;

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key.startsWith('--') && i + 1 < argv.length) {
      args[key.slice(2)] = argv[i + 1];
      i++;
    }
  }
  return args;
}

function bilinearSample(arr, offset, cols, rows, fx, fy) {
  const cx = Math.max(0, Math.min(cols - 1, fx));
  const cy = Math.max(0, Math.min(rows - 1, fy));
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(cols - 1, x0 + 1);
  const y1 = Math.min(rows - 1, y0 + 1);
  const tx = cx - x0;
  const ty = cy - y0;
  const v00 = arr[offset + y0 * cols + x0];
  const v10 = arr[offset + y0 * cols + x1];
  const v01 = arr[offset + y1 * cols + x0];
  const v11 = arr[offset + y1 * cols + x1];
  // Across a depth step the mean would float between both sides, which shows up as spikes
  const low = Math.min(v00, v10, v01, v11);
  if (Math.max(v00, v10, v01, v11) - low > 0.08 * low) {
    return ty < 0.5 ? (tx < 0.5 ? v00 : v10) : (tx < 0.5 ? v01 : v11);
  }
  return (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const rawPath = args.raw;
  const depthsBinPath = args['depths-bin'];
  const metaPath = args.meta;
  const outMeshPath = args['out-mesh'];
  const outManifestPath = args['out-manifest'];
  const scriptsDir = args['scripts-dir']
    ? path.resolve(args['scripts-dir'])
    : path.resolve(__dirname, '..', '..', 'scripts');

  if (!rawPath || !depthsBinPath || !metaPath || !outMeshPath || !outManifestPath) {
    throw new Error(
      'Usage: node reconstruct_da3_cli.mjs --raw <raw_scan.scraw> --depths-bin <depths.f32> --meta <depths_meta.json> --out-mesh <mesh_da3.bin> --out-manifest <manifest_da3.json> [--scripts-dir <dir>]'
    );
  }

  const t0 = Date.now();
  const pullScanUrl = pathToFileURL(path.join(scriptsDir, 'pull-scan.mjs')).href;
  const { parseSCR1Bundle } = await import(pullScanUrl);

  const srcReconstruct = await fs.readFile(path.join(scriptsDir, 'reconstruct-scan.mjs'), 'utf8');
  const tmpLibPath = path.join(os.tmpdir(), `scanspace_reconstruct_da3_${process.pid}_${Date.now()}.mjs`);
  const libSrc = srcReconstruct
    .replace("from './pull-scan.mjs';", `from ${JSON.stringify(pullScanUrl)};`)
    .replace('function buildTexturedSCM1V2(', 'export function buildTexturedSCM1V2(')
    .replace('const MAX_BLOCKS = 12000;', 'const MAX_BLOCKS = 24000;')
    .replaceAll('<= 5.2', '<= 7.0')
    .replaceAll('> 5.2', '> 7.0')
    .replace('zCam > 5.6', 'zCam > 7.5')
    .replace('zCamCenter > 5.7', 'zCamCenter > 7.5')
    .replace('zCam > 5.3', 'zCam > 7.2')
    .replace('const minBoundX = minPolyX - 0.45;', 'const minBoundX = minPolyX - 1.25;')
    .replace('const maxBoundX = maxPolyX + 0.45;', 'const maxBoundX = maxPolyX + 1.25;')
    .replace('const minBoundZ = minPolyZ - 0.45;', 'const minBoundZ = minPolyZ - 1.25;')
    .replace('const maxBoundZ = maxPolyZ + 0.45;', 'const maxBoundZ = maxPolyZ + 1.25;')
    .replace(
      'if (vzPos < minPolyZ - 0.5 || vzPos > maxPolyZ + 0.5) continue;',
      'if (vzPos < minPolyZ - 1.25 || vzPos > maxPolyZ + 1.25) continue;'
    )
    .replace(
      'if (vxPos < minPolyX - 0.5 || vxPos > maxPolyX + 0.5) continue;',
      'if (vxPos < minPolyX - 1.25 || vxPos > maxPolyX + 1.25) continue;'
    )
    .replace('const thresh = 0.14 * z;', 'const thresh = 0.12 * z;')
    .replace(
      'removeSmallIslands(clippedIndices, rawVerts, walls, floorY, ceilingY, 36, coarseTriangleArea)',
      'removeSmallIslands(clippedIndices, rawVerts, walls, floorY, ceilingY, 90, coarseTriangleArea)'
    )
    .replace(
      '      textureFile: pc.textureFile,',
      '      textureFile: pc.textureFile,\n      rawKfIndex: pc.kfIdx,'
    );

  await fs.writeFile(tmpLibPath, libSrc, 'utf8');

  try {
    const {
      buildWallSegments,
      filterKeyframeGrid,
      alignAllKeyframes,
      dropPointsAboveCeiling,
      reconstructTSDF,
      buildTexturedSCM1V2,
    } = await import(pathToFileURL(tmpLibPath).href);

    const [rawBytes, depthsBuf, metaRaw] = await Promise.all([
      fs.readFile(rawPath),
      fs.readFile(depthsBinPath),
      fs.readFile(metaPath, 'utf8'),
    ]);

    const { header, keyframes } = parseSCR1Bundle(rawBytes);
    const metaJson = JSON.parse(metaRaw);
    const depthsF32 = new Float32Array(
      depthsBuf.buffer,
      depthsBuf.byteOffset,
      Math.floor(depthsBuf.byteLength / 4)
    );

    const offsets = Array.isArray(metaJson.offsets) ? metaJson.offsets : null;
    const dims = Array.isArray(metaJson.dims) ? metaJson.dims : null;
    if (metaJson.count !== keyframes.length) {
      throw new Error(`Depth count (${metaJson.count}) != SCR1 keyframes (${keyframes.length})`);
    }

    for (let k = 0; k < keyframes.length; k++) {
      const kf = keyframes[k];
      const meta = kf.meta;
      if (Array.isArray(metaJson.sharpness) && Number.isFinite(metaJson.sharpness[k])) {
        meta.sharpness = metaJson.sharpness[k];
      }
      const cols = meta.gridCols;
      const rows = meta.gridRows;
      const fitW = meta.fitWidth;
      const padX = meta.padX;
      const [camX, camY, camZ] = meta.cameraPos;

      const srcCols = dims?.[k]?.[0] ?? cols;
      const srcRows = dims?.[k]?.[1] ?? rows;
      const srcOffset = offsets ? offsets[k] : k * cols * rows;

      const xMin = padX + 8.0;
      const xMax = padX + fitW - 8.0;
      const yMin = 8.0;
      const yMax = MODEL_HEIGHT - 8.0;

      const newDepths = new Float32Array(cols * rows);
      const newWorldPoints = new Float32Array(cols * rows * 3);

      for (let r = 0; r < rows; r++) {
        const my = yMin + ((r + 0.5) / rows) * (yMax - yMin);
        const v = my / MODEL_HEIGHT;
        const fy = v * srcRows - 0.5;
        for (let c = 0; c < cols; c++) {
          const mx = xMin + ((c + 0.5) / cols) * (xMax - xMin);
          const u = (mx - padX) / Math.max(1.0, fitW);
          const fx = u * srcCols - 0.5;

          const zNew = bilinearSample(depthsF32, srcOffset, srcCols, srcRows, fx, fy);
          const j = r * cols + c;
          const zOld = kf.depths[j];
          if (zOld > 0.05 && Number.isFinite(zNew) && zNew >= 0.30 && zNew <= 7.0) {
            const scale = zNew / zOld;
            newDepths[j] = zNew;
            newWorldPoints[j * 3] = camX + (kf.worldPoints[j * 3] - camX) * scale;
            newWorldPoints[j * 3 + 1] = camY + (kf.worldPoints[j * 3 + 1] - camY) * scale;
            newWorldPoints[j * 3 + 2] = camZ + (kf.worldPoints[j * 3 + 2] - camZ) * scale;
          }
        }
      }

      // Recompute clean camera-facing worldNormals directly from DA3 3D points
      const newNormals = new Float32Array(cols * rows * 3);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const j = r * cols + c;
          const z = newDepths[j];
          if (z <= 0.05) continue;

          const px = newWorldPoints[j * 3];
          const py = newWorldPoints[j * 3 + 1];
          const pz = newWorldPoints[j * 3 + 2];
          const maxDz = 0.16 * z;

          const jL = c > 0 ? r * cols + (c - 1) : -1;
          const jR = c + 1 < cols ? r * cols + (c + 1) : -1;
          const okL = jL >= 0 && newDepths[jL] > 0.05 && Math.abs(newDepths[jL] - z) <= maxDz;
          const okR = jR >= 0 && newDepths[jR] > 0.05 && Math.abs(newDepths[jR] - z) <= maxDz;
          let dx = null;
          if (okL && okR) {
            dx = [
              newWorldPoints[jR * 3] - newWorldPoints[jL * 3],
              newWorldPoints[jR * 3 + 1] - newWorldPoints[jL * 3 + 1],
              newWorldPoints[jR * 3 + 2] - newWorldPoints[jL * 3 + 2],
            ];
          } else if (okR) {
            dx = [
              newWorldPoints[jR * 3] - px,
              newWorldPoints[jR * 3 + 1] - py,
              newWorldPoints[jR * 3 + 2] - pz,
            ];
          } else if (okL) {
            dx = [
              px - newWorldPoints[jL * 3],
              py - newWorldPoints[jL * 3 + 1],
              pz - newWorldPoints[jL * 3 + 2],
            ];
          }

          const jU = r > 0 ? (r - 1) * cols + c : -1;
          const jD = r + 1 < rows ? (r + 1) * cols + c : -1;
          const okU = jU >= 0 && newDepths[jU] > 0.05 && Math.abs(newDepths[jU] - z) <= maxDz;
          const okD = jD >= 0 && newDepths[jD] > 0.05 && Math.abs(newDepths[jD] - z) <= maxDz;
          let dy = null;
          if (okU && okD) {
            dy = [
              newWorldPoints[jD * 3] - newWorldPoints[jU * 3],
              newWorldPoints[jD * 3 + 1] - newWorldPoints[jU * 3 + 1],
              newWorldPoints[jD * 3 + 2] - newWorldPoints[jU * 3 + 2],
            ];
          } else if (okD) {
            dy = [
              newWorldPoints[jD * 3] - px,
              newWorldPoints[jD * 3 + 1] - py,
              newWorldPoints[jD * 3 + 2] - pz,
            ];
          } else if (okU) {
            dy = [
              px - newWorldPoints[jU * 3],
              py - newWorldPoints[jU * 3 + 1],
              pz - newWorldPoints[jU * 3 + 2],
            ];
          }

          const tcx = camX - px;
          const tcy = camY - py;
          const tcz = camZ - pz;
          let nx = tcx;
          let ny = tcy;
          let nz = tcz;
          if (dx && dy) {
            const cxN = dx[1] * dy[2] - dx[2] * dy[1];
            const cyN = dx[2] * dy[0] - dx[0] * dy[2];
            const czN = dx[0] * dy[1] - dx[1] * dy[0];
            const nLen = Math.hypot(cxN, cyN, czN);
            if (nLen > 1e-6) {
              nx = cxN / nLen;
              ny = cyN / nLen;
              nz = czN / nLen;
              if (nx * tcx + ny * tcy + nz * tcz < 0) {
                nx = -nx;
                ny = -ny;
                nz = -nz;
              }
            } else {
              const tcLen = Math.hypot(tcx, tcy, tcz) || 1.0;
              nx = tcx / tcLen;
              ny = tcy / tcLen;
              nz = tcz / tcLen;
            }
          } else {
            const tcLen = Math.hypot(tcx, tcy, tcz) || 1.0;
            nx = tcx / tcLen;
            ny = tcy / tcLen;
            nz = tcz / tcLen;
          }
          newNormals[j * 3] = nx;
          newNormals[j * 3 + 1] = ny;
          newNormals[j * 3 + 2] = nz;
        }
      }

      kf.depths = newDepths;
      kf.worldPoints = newWorldPoints;
      kf.worldNormals = newNormals;
      // The same depth at the worker's full grid, for furniture
      kf.fineDepth = {
        cols: srcCols,
        rows: srcRows,
        depths: depthsF32.subarray(srcOffset, srcOffset + srcCols * srcRows),
      };
    }

    const polygon = header.polygon || [];
    const floorY = Number(header.floorY) || 0;
    const ceilingHeight = Number(header.ceilingHeight) || 2.6;
    const minX = Number(header.minX) || 0;
    const minZ = Number(header.minZ) || 0;
    const walls = buildWallSegments(polygon);
    const maxWallY = floorY + ceilingHeight + 0.15;

    const filtered = keyframes.map(filterKeyframeGrid);
    const alignedInputs = alignAllKeyframes(keyframes, filtered, walls, floorY, maxWallY);
    const fusedMesh = reconstructTSDF(
      dropPointsAboveCeiling(alignedInputs, floorY, ceilingHeight),
      polygon,
      floorY,
      ceilingHeight,
      { fineDetail: true }
    );
    if (!fusedMesh) {
      throw new Error('DA3 TSDF reconstruction returned null');
    }

    const out = buildTexturedSCM1V2(fusedMesh, alignedInputs, walls, floorY, ceilingHeight, minX, minZ);
    const finalManifest = {
      ...out.manifest,
      cloudEnhanced: true,
      cloudModel: metaJson.model || 'DA3NESTED-GIANT-LARGE-1.1',
      stats: {
        ...out.stats,
        meshBinBytes: out.binBuf.byteLength,
        elapsedMs: Date.now() - t0,
      },
    };

    await fs.mkdir(path.dirname(path.resolve(outMeshPath)), { recursive: true });
    await fs.mkdir(path.dirname(path.resolve(outManifestPath)), { recursive: true });
    await fs.writeFile(outMeshPath, out.binBuf);
    await fs.writeFile(outManifestPath, JSON.stringify(finalManifest, null, 2));
    console.log(JSON.stringify(finalManifest.stats));
  } finally {
    await fs.unlink(tmpLibPath).catch(() => {});
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack || err.message : err);
  process.exit(1);
});
