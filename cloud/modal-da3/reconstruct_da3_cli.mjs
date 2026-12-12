#!/usr/bin/env node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODEL_HEIGHT = 392;
const MODEL_WIDTH = 518;
// Extra shape photos (raw_geo.scraw) count for less than a texture photo in the surface
const GEO_WEIGHT = 0.7;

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

function readSCR1Header(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 12 || view.getUint32(0, true) !== 0x53435231) throw new Error('Not an SCR1 file');
  const headerLen = view.getUint32(8, true);
  return JSON.parse(Buffer.from(bytes.buffer, bytes.byteOffset + 12, headerLen).toString('utf8'));
}

/**
 * A shape photo (no phone depth) as a keyframe-like record: the same grid and camera fields as a keyframe, with
 * depth 1 m everywhere, so the DA3 step below scales its rays to the real depth exactly as for keyframes.
 * `rgb` is the photo at grid size (RGB bytes), from the worker.
 */
function geometryKeyframe(g, rgb) {
  const ct = g.cameraTransform;
  const k = g.intrinsics;
  const portrait = g.orientation === 6 || g.orientation === 8;
  const imageWidth = Number(g.imageWidth);
  const imageHeight = Number(g.imageHeight);
  const fitWidth = portrait ? Math.max(120, Math.min(MODEL_WIDTH, Math.round(MODEL_HEIGHT * imageHeight / imageWidth))) : MODEL_WIDTH;
  const padX = portrait ? Math.floor((MODEL_WIDTH - fitWidth) * 0.5) : 0;
  const cols = portrait ? 96 : 128;
  const rows = portrait ? 128 : 96;
  const inv = new Array(16).fill(0);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) inv[j * 4 + i] = ct[i * 4 + j];
    inv[12 + i] = -(ct[i * 4] * ct[12] + ct[i * 4 + 1] * ct[13] + ct[i * 4 + 2] * ct[14]);
  }
  inv[15] = 1;
  const meta = {
    ...g,
    imageWidth,
    imageHeight,
    fitWidth,
    padX,
    gridCols: cols,
    gridRows: rows,
    cameraPos: [ct[12], ct[13], ct[14]],
    cameraFwd: [-ct[8], -ct[9], -ct[10]],
    invCameraTransform: inv,
    medianRelError: 0.05,
    isGeometry: true,
  };
  const fx = k[0], fy = k[4], cx = k[6], cy = k[7];
  const count = cols * rows;
  const depths = new Float32Array(count).fill(1);
  const worldPoints = new Float32Array(count * 3);
  const xMin = padX + 8.0, xMax = padX + fitWidth - 8.0;
  const yMin = 8.0, yMax = MODEL_HEIGHT - 8.0;
  for (let r = 0; r < rows; r++) {
    const vn = (yMin + ((r + 0.5) / rows) * (yMax - yMin)) / MODEL_HEIGHT;
    for (let c = 0; c < cols; c++) {
      const un = (xMin + ((c + 0.5) / cols) * (xMax - xMin) - padX) / Math.max(1, fitWidth);
      // Upright photo position back to the sensor (the inverse of sensorToModel)
      let su, sv;
      if (g.orientation === 6) { su = vn * imageWidth; sv = (1 - un) * imageHeight; }
      else if (g.orientation === 8) { su = (1 - vn) * imageWidth; sv = un * imageHeight; }
      else if (g.orientation === 3) { su = (1 - un) * imageWidth; sv = (1 - vn) * imageHeight; }
      else { su = un * imageWidth; sv = vn * imageHeight; }
      // ARKit camera: x right, y up, looking down -z; 1 m in front
      const px = (su - cx) / fx, py = (cy - sv) / fy, pz = -1;
      const j = (r * cols + c) * 3;
      worldPoints[j] = ct[0] * px + ct[4] * py + ct[8] * pz + ct[12];
      worldPoints[j + 1] = ct[1] * px + ct[5] * py + ct[9] * pz + ct[13];
      worldPoints[j + 2] = ct[2] * px + ct[6] * py + ct[10] * pz + ct[14];
    }
  }
  const rgbGrid = new Float32Array(count * 3);
  if (rgb && rgb.length >= count * 3) {
    for (let i = 0; i < count * 3; i++) rgbGrid[i] = rgb[i] / 255;
  } else {
    rgbGrid.fill(0.6);
  }
  return { meta, depths, worldPoints, worldNormals: new Float32Array(count * 3), rgbGrid };
}

/** Per-photo depth scale the alignment gave each keyframe (aligned / before), as a median. */
function alignmentScale(before, after) {
  const ratios = [];
  for (let j = 0; j < before.length; j += 7) {
    if (before[j] > 0.3 && after[j] > 0.3) ratios.push(after[j] / before[j]);
  }
  if (ratios.length < 20) return 1;
  ratios.sort((a, b) => a - b);
  return ratios[ratios.length >> 1];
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
      'Usage: node reconstruct_da3_cli.mjs --raw <raw_scan.scraw> --depths-bin <depths.f32> --meta <depths_meta.json> --out-mesh <mesh_da3.bin> --out-manifest <manifest_da3.json> [--geo-raw <raw_geo.scraw> --geo-rgb <geo_rgb.u8>] [--scripts-dir <dir>]'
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

    const { header, keyframes: textureKeyframes } = parseSCR1Bundle(rawBytes);
    const metaJson = JSON.parse(metaRaw);
    // Shape photos follow the keyframes in the depth file; they shape the surface but are never textures
    const geoCount = Math.max(0, Number(metaJson.geoCount) || 0);
    let geoKeyframes = [];
    if (geoCount > 0) {
      if (!args['geo-raw']) throw new Error('depths_meta has shape photos but no --geo-raw was given');
      const geoHeader = readSCR1Header(await fs.readFile(args['geo-raw']));
      const used = Array.isArray(metaJson.geoIndices) ? metaJson.geoIndices : geoHeader.keyframes.map((_, i) => i);
      const rgbAll = args['geo-rgb'] ? await fs.readFile(args['geo-rgb']) : null;
      const rgbOffsets = Array.isArray(metaJson.geoRgbOffsets) ? metaJson.geoRgbOffsets : null;
      geoKeyframes = used.slice(0, geoCount).map((gi, n) => {
        const g = geoHeader.keyframes[gi];
        const rgb = rgbAll && rgbOffsets ? rgbAll.subarray(rgbOffsets[n], rgbOffsets[n] + 96 * 128 * 3) : null;
        return geometryKeyframe(g, rgb);
      });
    }
    const keyframes = textureKeyframes.concat(geoKeyframes);
    const depthsF32 = new Float32Array(
      depthsBuf.buffer,
      depthsBuf.byteOffset,
      Math.floor(depthsBuf.byteLength / 4)
    );

    const offsets = Array.isArray(metaJson.offsets) ? metaJson.offsets : null;
    const dims = Array.isArray(metaJson.dims) ? metaJson.dims : null;
    if (metaJson.count !== keyframes.length) {
      throw new Error(`Depth count (${metaJson.count}) != SCR1 keyframes + shape photos (${keyframes.length})`);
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

    const filtered = textureKeyframes.map(filterKeyframeGrid);
    const alignedInputs = alignAllKeyframes(textureKeyframes, filtered, walls, floorY, maxWallY);
    // Each shape photo takes the depth scale the alignment gave its nearest keyframes (DA3 saw them together)
    const kfScales = alignedInputs.map((a, k) => alignmentScale(filtered[k].depths, a.depths));
    const geoInputs = [];
    for (const gkf of geoKeyframes) {
      const g = gkf.meta;
      const near = textureKeyframes
        .map((kf, k) => {
          const m = kf.meta;
          const d = Math.hypot(g.cameraPos[0] - m.cameraPos[0], g.cameraPos[1] - m.cameraPos[1], g.cameraPos[2] - m.cameraPos[2]);
          const dot = g.cameraFwd[0] * m.cameraFwd[0] + g.cameraFwd[1] * m.cameraFwd[1] + g.cameraFwd[2] * m.cameraFwd[2];
          return { k, score: d + Math.acos(Math.max(-1, Math.min(1, dot))) * 0.8 };
        })
        .sort((a, b) => a.score - b.score)
        .slice(0, 3)
        .map(n => kfScales[n.k])
        .sort((a, b) => a - b);
      const scale = near.length ? near[near.length >> 1] : 1;
      const f = filterKeyframeGrid(gkf);
      const [cx0, cy0, cz0] = g.cameraPos;
      const depths = new Float32Array(f.depths.length);
      const points = new Float32Array(f.points.length);
      for (let j = 0; j < depths.length; j++) {
        depths[j] = f.depths[j] * scale;
        points[j * 3] = cx0 + (f.points[j * 3] - cx0) * scale;
        points[j * 3 + 1] = cy0 + (f.points[j * 3 + 1] - cy0) * scale;
        points[j * 3 + 2] = cz0 + (f.points[j * 3 + 2] - cz0) * scale;
      }
      // The fine pass fits its own correction from these depths (alignFineDepth)
      geoInputs.push({ kf: gkf, depths, points, validMask: f.validMask, weightScale: GEO_WEIGHT });
    }
    const tsdfInputs = geoInputs.length ? alignedInputs.concat(geoInputs) : alignedInputs;
    const fusedMesh = reconstructTSDF(
      dropPointsAboveCeiling(tsdfInputs, floorY, ceilingHeight),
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
        geometryPhotos: geoInputs.length,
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
