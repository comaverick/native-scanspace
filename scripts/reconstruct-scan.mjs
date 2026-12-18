#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSCR1Bundle } from './pull-scan.mjs';

/** How strongly a photo's sharpness counts when choosing which photo colours a surface. */
const SHARPNESS_WEIGHT_POWER = 1.0;
/** Pure-white (blown-out) spots: depth there is unreliable (glass, glare) and their colour is lost. Set
 * SCANSPACE_CLIP_AWARE=0 to compare without. */
const CLIP_AWARE = process.env.SCANSPACE_CLIP_AWARE !== '0';
const CLIP_LUMA = 0.96;

const MODEL_WIDTH = 518;
const MODEL_HEIGHT = 392;

// Tuned Interior-Biased TSDF + Higher Ceiling Bound parameters
const VOXEL_SIZE = 0.05;
const TRUNC_POS = 0.16;
const TRUNC_NEG = 0.24;
const BLOCK_DIM = 8;
const BLOCK_VOXELS = 512;
const MAX_BLOCKS = 12000;

function blockKeyInt(bx, by, bz) {
  return ((bz + 512) * 1048576) + ((by + 512) * 1024) + (bx + 512);
}

function cellKeyStr(gx, gy, gz) {
  return `${gx},${gy},${gz}`;
}

function edgeKeyBig(a, b) {
  const lo = a < b ? a : b;
  const hi = a < b ? b : a;
  return hi * 4294967296 + lo;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function luma(r, g, b) {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function smoothFalloff(x, fullBelow, zeroAbove) {
  if (x <= fullBelow) return 1.0;
  if (x >= zeroAbove) return 0.0;
  const t = (x - fullBelow) / Math.max(1e-5, zeroAbove - fullBelow);
  return 1.0 - t * t * (3.0 - 2.0 * t);
}

function signedArea2D(poly) {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum * 0.5;
}

export function buildWallSegments(polygon) {
  if (!polygon || polygon.length < 3) return [];
  const areaSign = signedArea2D(polygon) >= 0 ? 1.0 : -1.0;
  const walls = [];
  const limit = Math.min(16, polygon.length);
  for (let i = 0; i < limit; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    if (len <= 1e-4) continue;
    const dirX = dx / len;
    const dirZ = dz / len;
    const inX = areaSign >= 0 ? -dirZ : dirZ;
    const inZ = areaSign >= 0 ? dirX : -dirX;
    walls.push({ ax: a[0], az: a[1], bx: b[0], bz: b[1], dirX, dirZ, len, inX, inZ });
  }
  return walls;
}

function pointInsidePolygon2D(px, pz, poly) {
  if (!poly || poly.length < 3) return true;
  let inside = false;
  let j = poly.length - 1;
  for (let i = 0; i < poly.length; i++) {
    const ax = poly[i][0], az = poly[i][1];
    const bx = poly[j][0], bz = poly[j][1];
    if (((az > pz) !== (bz > pz)) && (px < (bx - ax) * (pz - az) / ((bz - az) + 1e-6) + ax)) {
      inside = !inside;
    }
    j = i;
  }
  return inside;
}

function minWallDistance2D(px, pz, walls) {
  let best = Number.MAX_VALUE;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    const rx = px - w.ax;
    const rz = pz - w.az;
    const proj = clamp(rx * w.dirX + rz * w.dirZ, 0, w.len);
    const cx = w.ax + w.dirX * proj;
    const cz = w.az + w.dirZ * proj;
    const d = Math.hypot(px - cx, pz - cz);
    if (d < best) best = d;
  }
  return best;
}

function sensorToModel(u, v, origW, origH, orientation, fitW, padX) {
  const h = MODEL_HEIGHT;
  const w = MODEL_WIDTH;
  switch (orientation) {
    case 6: // .right
      return [padX + (1.0 - v / origH) * fitW, (u / origW) * h];
    case 8: // .left
      return [padX + (v / origH) * fitW, (1.0 - u / origW) * h];
    case 3: // .down
      return [(1.0 - u / origW) * w, (1.0 - v / origH) * h];
    default: // .up (1)
      return [(u / origW) * w, (v / origH) * h];
  }
}

function viewPairDistance(posA, fwdA, posB, fwdB) {
  const dist = Math.hypot(posA[0] - posB[0], posA[1] - posB[1], posA[2] - posB[2]);
  const dot = clamp(fwdA[0] * fwdB[0] + fwdA[1] * fwdB[1] + fwdA[2] * fwdB[2], -1, 1);
  return dist + Math.acos(dot) * 1.4;
}

function projectWorldPoint(px, py, pz, meta, allowEdge = false) {
  const m = meta.invCameraTransform;
  const cxCam = m[0] * px + m[4] * py + m[8] * pz + m[12];
  const cyCam = m[1] * px + m[5] * py + m[9] * pz + m[13];
  const czCam = m[2] * px + m[6] * py + m[10] * pz + m[14];
  const zCam = -czCam;
  if (allowEdge) {
    if (zCam < 0.15 || zCam > 8.0) return null;
  } else {
    if (zCam < 0.30 || zCam > 5.6) return null;
  }

  const intr = meta.intrinsics;
  const fx = intr[0];
  const fy = intr[4];
  const cx = intr[6];
  const cy = intr[7];
  if (fx <= 1 || fy <= 1) return null;

  const su = fx * (cxCam / zCam) + cx;
  const sv = cy - fy * (cyCam / zCam);
  if (!allowEdge) {
    if (su < 2.0 || su > meta.imageWidth - 2.0 || sv < 2.0 || sv > meta.imageHeight - 2.0) {
      return null;
    }
  }

  const [mx, my] = sensorToModel(
    su,
    sv,
    meta.imageWidth,
    meta.imageHeight,
    meta.orientation,
    meta.fitWidth,
    meta.padX
  );

  let uCoord, vCoord;
  if (meta.uvIsUnpadded) {
    uCoord = (mx - meta.padX) / Math.max(1.0, meta.fitWidth);
    vCoord = my / MODEL_HEIGHT;
  } else {
    uCoord = (mx - meta.cropX0) / Math.max(1.0, meta.texWidth);
    vCoord = my / Math.max(1.0, meta.texHeight);
  }

  const xMin = meta.padX + 8.0;
  const xMax = meta.padX + meta.fitWidth - 8.0;
  const yMin = 8.0;
  const yMax = MODEL_HEIGHT - 8.0;
  const fxGrid = ((mx - xMin) / Math.max(1.0, xMax - xMin)) * meta.gridCols - 0.5;
  const fyGrid = ((my - yMin) / Math.max(1.0, yMax - yMin)) * meta.gridRows - 0.5;

  return { zCam, mx, my, u: uCoord, v: vCoord, fxGrid, fyGrid };
}

function sampleAlignedDepth(meta, depths, validMask, fxGrid, fyGrid) {
  const cols = meta.gridCols;
  const rows = meta.gridRows;
  if (fxGrid < -0.49 || fxGrid > cols - 1 + 0.49 || fyGrid < -0.49 || fyGrid > rows - 1 + 0.49) {
    return null;
  }
  const c0 = Math.floor(fxGrid);
  const r0 = Math.floor(fyGrid);
  const c1 = c0 + 1;
  const r1 = r0 + 1;
  if (c0 >= 0 && r0 >= 0 && c1 < cols && r1 < rows) {
    const tx = fxGrid - c0;
    const ty = fyGrid - r0;
    const i00 = r0 * cols + c0;
    const i10 = i00 + 1;
    const i01 = i00 + cols;
    const i11 = i01 + 1;
    if (validMask[i00] && validMask[i10] && validMask[i01] && validMask[i11]) {
      const z00 = depths[i00], z10 = depths[i10], z01 = depths[i01], z11 = depths[i11];
      if (z00 >= 0.40 && z00 <= 5.2 && z10 >= 0.40 && z10 <= 5.2 &&
          z01 >= 0.40 && z01 <= 5.2 && z11 >= 0.40 && z11 <= 5.2) {
        const minZ = Math.min(z00, z10, z01, z11);
        const maxZ = Math.max(z00, z10, z01, z11);
        if (maxZ - minZ <= 0.16 * minZ) {
          const w00 = (1 - tx) * (1 - ty);
          const w10 = tx * (1 - ty);
          const w01 = (1 - tx) * ty;
          const w11 = tx * ty;
          return z00 * w00 + z10 * w10 + z01 * w01 + z11 * w11;
        }
      }
    }
  }
  const nc = clamp(Math.round(fxGrid), 0, cols - 1);
  const nr = clamp(Math.round(fyGrid), 0, rows - 1);
  const nIdx = nr * cols + nc;
  const nz = depths[nIdx];
  return validMask[nIdx] && nz >= 0.40 && nz <= 5.2 ? nz : null;
}

function sampleKeyframeRGB(meta, rgbGrid, fxGrid, fyGrid) {
  const cols = meta.gridCols;
  const rows = meta.gridRows;
  if (cols < 2 || rows < 2 || fxGrid < 0 || fxGrid >= cols - 1 || fyGrid < 0 || fyGrid >= rows - 1) {
    return null;
  }
  const c0 = Math.floor(fxGrid);
  const r0 = Math.floor(fyGrid);
  const tx = fxGrid - c0;
  const ty = fyGrid - r0;
  const i00 = r0 * cols + c0;
  const i10 = i00 + 1;
  const i01 = i00 + cols;
  const i11 = i01 + 1;
  const w00 = (1 - tx) * (1 - ty);
  const w10 = tx * (1 - ty);
  const w01 = (1 - tx) * ty;
  const w11 = tx * ty;
  return [
    rgbGrid[i00 * 3] * w00 + rgbGrid[i10 * 3] * w10 + rgbGrid[i01 * 3] * w01 + rgbGrid[i11 * 3] * w11,
    rgbGrid[i00 * 3 + 1] * w00 + rgbGrid[i10 * 3 + 1] * w10 + rgbGrid[i01 * 3 + 1] * w01 + rgbGrid[i11 * 3 + 1] * w11,
    rgbGrid[i00 * 3 + 2] * w00 + rgbGrid[i10 * 3 + 2] * w10 + rgbGrid[i01 * 3 + 2] * w01 + rgbGrid[i11 * 3 + 2] * w11
  ];
}

export function filterKeyframeGrid(kf) {
  const cols = kf.meta.gridCols;
  const rows = kf.meta.gridRows;
  const count = cols * rows;
  const [camX, camY, camZ] = kf.meta.cameraPos;
  let curDepths = new Float32Array(kf.depths);
  let curPoints = new Float32Array(kf.worldPoints);

  for (let pass = 0; pass < 2; pass++) {
    const nextDepths = new Float32Array(curDepths);
    const nextPoints = new Float32Array(curPoints);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const z = curDepths[idx];
        if (z < 0.40 || z > 5.2) continue;
        const maxDelta = 0.06 * z;
        const sigma = Math.max(1e-4, 0.03 * z);
        let accZ = z * 4.0;
        let wSum = 4.0;
        for (let dr = -1; dr <= 1; dr++) {
          const nr = r + dr;
          if (nr < 0 || nr >= rows) continue;
          for (let dc = -1; dc <= 1; dc++) {
            if (dr === 0 && dc === 0) continue;
            const nc = c + dc;
            if (nc < 0 || nc >= cols) continue;
            const nz = curDepths[nr * cols + nc];
            const dz = Math.abs(nz - z);
            if (nz >= 0.40 && nz <= 5.2 && dz <= maxDelta) {
              const spatialW = (dr === 0 || dc === 0) ? 2.0 : 1.0;
              const ratio = dz / sigma;
              const w = spatialW * Math.exp(-0.5 * ratio * ratio);
              accZ += nz * w;
              wSum += w;
            }
          }
        }
        const smoothZ = accZ / wSum;
        nextDepths[idx] = smoothZ;
        const scale = smoothZ / z;
        const pOff = idx * 3;
        nextPoints[pOff] = camX + (curPoints[pOff] - camX) * scale;
        nextPoints[pOff + 1] = camY + (curPoints[pOff + 1] - camY) * scale;
        nextPoints[pOff + 2] = camZ + (curPoints[pOff + 2] - camZ) * scale;
      }
    }
    curDepths = nextDepths;
    curPoints = nextPoints;
  }

  const validMask = new Uint8Array(count);
  validMask.fill(1);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      const z = curDepths[idx];
      if (z < 0.40 || z > 5.2) {
        validMask[idx] = 0;
        continue;
      }
      if (r / Math.max(1, rows) >= 0.88 && z < 0.75) {
        validMask[idx] = 0;
        continue;
      }
      const thresh = 0.14 * z;
      let hasJump = false;
      for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const nr = r + dr;
        const nc = c + dc;
        if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
        const nz = curDepths[nr * cols + nc];
        if (nz < 0.40 || nz > 5.2 || Math.abs(nz - z) > thresh) {
          hasJump = true;
          break;
        }
      }
      if (hasJump) validMask[idx] = 0;
    }
  }
  // Inside a blown-out patch (the spot and most of its neighbours pure white), depth is a guess: a window, glare
  if (CLIP_AWARE && kf.rgbGrid?.length === count * 3) {
    const white = new Uint8Array(count);
    for (let i = 0; i < count; i++) {
      white[i] = luma(kf.rgbGrid[i * 3], kf.rgbGrid[i * 3 + 1], kf.rgbGrid[i * 3 + 2]) >= CLIP_LUMA ? 1 : 0;
    }
    for (let r = 1; r < rows - 1; r++) {
      for (let c = 1; c < cols - 1; c++) {
        const idx = r * cols + c;
        if (!white[idx]) continue;
        let n = 0;
        for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) n += white[idx + dr * cols + dc];
        if (n >= 8) validMask[idx] = 0;
      }
    }
  }
  return { points: curPoints, depths: curDepths, validMask };
}

function applySpatialAffineDepthTransform(meta, points, depths, s, t, gu = 0.0, gv = 0.0) {
  const [camX, camY, camZ] = meta.cameraPos;
  const cols = meta.gridCols;
  const rows = meta.gridRows;
  const denomC = Math.max(1, cols - 1);
  const denomR = Math.max(1, rows - 1);
  const outPoints = new Float32Array(points);
  const outDepths = new Float32Array(depths);
  for (let r = 0; r < rows; r++) {
    const vn = r / denomR - 0.5;
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const z = depths[i];
      if (z < 0.40 || z > 5.2) continue;
      const un = c / denomC - 0.5;
      const sLocal = clamp(s + gu * un + gv * vn, 0.45, 2.20);
      const invZNew = sLocal / z + t;
      if (invZNew <= 0.14) continue;
      const zNew = clamp(1.0 / invZNew, 0.38, 5.4);
      outDepths[i] = zNew;
      const sc = zNew / z;
      const pOff = i * 3;
      outPoints[pOff] = camX + (points[pOff] - camX) * sc;
      outPoints[pOff + 1] = camY + (points[pOff + 1] - camY) * sc;
      outPoints[pOff + 2] = camZ + (points[pOff + 2] - camZ) * sc;
    }
  }
  return { points: outPoints, depths: outDepths };
}

function solve4x4(A, b) {
  const M = A.map((row, idx) => [...row, b[idx]]);
  for (let i = 0; i < 4; i++) {
    let piv = i;
    for (let r = i + 1; r < 4; r++) {
      if (Math.abs(M[r][i]) > Math.abs(M[piv][i])) piv = r;
    }
    if (piv !== i) {
      const tmp = M[i];
      M[i] = M[piv];
      M[piv] = tmp;
    }
    if (Math.abs(M[i][i]) < 1e-9) return null;
    for (let r = i + 1; r < 4; r++) {
      const factor = M[r][i] / M[i][i];
      for (let c = i; c < 5; c++) M[r][c] -= factor * M[i][c];
    }
  }
  const x = [0, 0, 0, 0];
  for (let i = 3; i >= 0; i--) {
    let sum = M[i][4];
    for (let c = i + 1; c < 4; c++) sum -= M[i][c] * x[c];
    x[i] = sum / M[i][i];
  }
  return x;
}

function measureAlignmentStats(keyframes, pointsArr, depthsArr, validMasks, floorY) {
  const kCount = keyframes.length;
  let totalPairs = 0, over10 = 0, over20 = 0, over40 = 0;
  let closePairs = 0, closeOver10 = 0, closeOver20 = 0, closeOver40 = 0;
  const floorMedians = [];

  for (let k = 0; k < kCount; k++) {
    const norms = keyframes[k].worldNormals;
    const pts = pointsArr[k];
    const dps = depthsArr[k];
    const valid = validMasks[k];
    const fYs = [];
    for (let i = 0; i < dps.length; i += 2) {
      if (!valid[i]) continue;
      const z = dps[i];
      if (z < 0.40 || z > 5.2) continue;
      const ny = norms[i * 3 + 1];
      const py = pts[i * 3 + 1];
      if (ny > 0.75 && py < floorY + 0.6) fYs.push(py);
    }
    if (fYs.length >= 200) {
      fYs.sort((a, b) => a - b);
      floorMedians.push(fYs[Math.floor(fYs.length / 2)]);
    }
  }

  for (let k = 0; k < kCount; k++) {
    const metaA = keyframes[k].meta;
    const normsA = keyframes[k].worldNormals;
    const colsA = metaA.gridCols, rowsA = metaA.gridRows;
    for (let j = k + 1; j < kCount; j++) {
      const metaB = keyframes[j].meta;
      const pA = metaA.cameraPos, pB = metaB.cameraPos;
      const fA = metaA.cameraFwd, fB = metaB.cameraFwd;
      const camDist = Math.hypot(pA[0] - pB[0], pA[1] - pB[1], pA[2] - pB[2]);
      const fwdDot = fA[0] * fB[0] + fA[1] * fB[1] + fA[2] * fB[2];
      if (camDist >= 5.0 || fwdDot <= 0.10) continue;
      const refPts = pointsArr[j];
      const refDps = depthsArr[j];
      const refValid = validMasks[j];
      const normsB = keyframes[j].worldNormals;
      const dpsA = depthsArr[k];
      const validA = validMasks[k];
      for (let idx = 0; idx < refDps.length; idx += 16) {
        if (!refValid[idx] || refDps[idx] < 0.40 || refDps[idx] > 5.2) continue;
        const pOff = idx * 3;
        const proj = projectWorldPoint(refPts[pOff], refPts[pOff + 1], refPts[pOff + 2], metaA, false);
        if (!proj) continue;
        const zObs = sampleAlignedDepth(metaA, dpsA, validA, proj.fxGrid, proj.fyGrid);
        if (zObs === null) continue;
        const diff = Math.abs(zObs - proj.zCam);
        totalPairs++;
        if (diff > 0.10) over10++;
        if (diff > 0.20) over20++;
        if (diff > 0.40) over40++;
        if (camDist < 1.2) {
          const nc = clamp(Math.round(proj.fxGrid), 0, colsA - 1);
          const nr = clamp(Math.round(proj.fyGrid), 0, rowsA - 1);
          const idxA = (nr * colsA + nc) * 3;
          const dn = normsA[idxA] * normsB[pOff] + normsA[idxA + 1] * normsB[pOff + 1] + normsA[idxA + 2] * normsB[pOff + 2];
          if (dn >= 0.65) {
            closePairs++;
            if (diff > 0.10) closeOver10++;
            if (diff > 0.20) closeOver20++;
            if (diff > 0.40) closeOver40++;
          }
        }
      }
    }
  }

  floorMedians.sort((a, b) => a - b);
  return {
    all: {
      totalPairs,
      pctOver10cm: totalPairs > 0 ? Number(((100 * over10) / totalPairs).toFixed(2)) : 0,
      pctOver20cm: totalPairs > 0 ? Number(((100 * over20) / totalPairs).toFixed(2)) : 0,
      pctOver40cm: totalPairs > 0 ? Number(((100 * over40) / totalPairs).toFixed(2)) : 0
    },
    closeSameN: {
      totalPairs: closePairs,
      pctOver10cm: closePairs > 0 ? Number(((100 * closeOver10) / closePairs).toFixed(2)) : 0,
      pctOver20cm: closePairs > 0 ? Number(((100 * closeOver20) / closePairs).toFixed(2)) : 0,
      pctOver40cm: closePairs > 0 ? Number(((100 * closeOver40) / closePairs).toFixed(2)) : 0
    },
    floorSpreadM: floorMedians.length >= 2 ? Number((floorMedians[floorMedians.length - 1] - floorMedians[0]).toFixed(3)) : 0
  };
}

export function alignAllKeyframes(keyframes, filtered, walls, floorY, maxWallY) {
  void walls;
  void maxWallY;
  const kCount = keyframes.length;
  const rawPoints = filtered.map(f => f.points);
  const rawDepths = filtered.map(f => f.depths);
  const validMasks = filtered.map(f => f.validMask);
  let alignedPoints = rawPoints.map(p => new Float32Array(p));
  let alignedDepths = rawDepths.map(d => new Float32Array(d));

  const beforeStats = measureAlignmentStats(keyframes, alignedPoints, alignedDepths, validMasks, floorY);
  // SCANSPACE_DA3_ALIGN=0 (cloud depth fix): the depths were already made to agree photo to photo (one scale per photo,
  // harmonize_depths.py), so no per-photo warp: it bent good walls where photos overlap
  if (process.env.SCANSPACE_DA3_ALIGN === '0') {
    console.error('[Alignment] skipped', JSON.stringify({ before: beforeStats }));
    return keyframes.map((kf, k) => ({ kf, depths: alignedDepths[k], points: alignedPoints[k], validMask: filtered[k].validMask, weightScale: 1.0 }));
  }

  // Stage 0: Strict flat floor anchors (only keyframes with crisp flat floor views, IQR < 0.15)
  const floorAnchor = new Float64Array(kCount);
  const floorWeight = new Float64Array(kCount);
  const floorObsPerKf = Array.from({ length: kCount }, () => []);

  for (let k = 0; k < kCount; k++) {
    const meta = keyframes[k].meta;
    const pts = rawPoints[k];
    const dps = rawDepths[k];
    const valid = validMasks[k];
    const norms = keyframes[k].worldNormals;
    const cy = meta.cameraPos[1];
    const cols = meta.gridCols;
    const rows = meta.gridRows;
    const denomC = Math.max(1, cols - 1);
    const denomR = Math.max(1, rows - 1);
    const lms = [];
    const obsList = [];

    for (let r = 0; r < rows; r += 2) {
      const vn = r / denomR - 0.5;
      for (let c = 0; c < cols; c += 2) {
        const i = r * cols + c;
        if (!valid[i]) continue;
        const z = dps[i];
        if (z < 0.40 || z > 5.2) continue;
        const py = pts[i * 3 + 1];
        if (norms[i * 3 + 1] > 0.75 && Math.abs(py - floorY) <= 0.45) {
          const dy = cy - py;
          const tdy = cy - floorY;
          if (dy > 0.30 && tdy > 0.30) {
            const mult = tdy / dy;
            if (mult >= 0.65 && mult <= 1.55) {
              lms.push(Math.log(mult));
              const un = c / denomC - 0.5;
              const iz = 1.0 / z;
              obsList.push([iz, 1.0, un * iz, vn * iz, 1.0 / (z * mult)]);
            }
          }
        }
      }
    }

    if (lms.length >= 400) {
      lms.sort((a, b) => a - b);
      const iqr = lms[Math.floor(lms.length * 0.75)] - lms[Math.floor(lms.length * 0.25)];
      if (iqr < 0.15) {
        floorAnchor[k] = lms[Math.floor(lms.length * 0.5)];
        floorWeight[k] = 5.0;
        floorObsPerKf[k] = obsList;
      }
    }
  }

  // Stage 1: Global Log-Scale Graph (2 outer re-projections x 50 Huber Gauss-Seidel passes, occlusion-safe)
  const logM = new Float64Array(kCount);
  if (kCount >= 2) {
    for (let outer = 0; outer < 2; outer++) {
      const edges = [];
      for (let a = 0; a < kCount; a++) {
        const metaA = keyframes[a].meta;
        const dpsA = alignedDepths[a];
        const validA = validMasks[a];
        const normsA = keyframes[a].worldNormals;
        const rgbA = keyframes[a].rgbGrid;
        const colsA = metaA.gridCols, rowsA = metaA.gridRows;
        for (let b = 0; b < kCount; b++) {
          if (a === b) continue;
          const metaB = keyframes[b].meta;
          const camDist = Math.hypot(
            metaA.cameraPos[0] - metaB.cameraPos[0],
            metaA.cameraPos[1] - metaB.cameraPos[1],
            metaA.cameraPos[2] - metaB.cameraPos[2]
          );
          const fwdDot =
            metaA.cameraFwd[0] * metaB.cameraFwd[0] +
            metaA.cameraFwd[1] * metaB.cameraFwd[1] +
            metaA.cameraFwd[2] * metaB.cameraFwd[2];
          if (camDist >= 2.8 || fwdDot <= -0.65) continue;

          const baseProx = 1.0 / (0.35 + camDist * camDist);
          const ptsB = alignedPoints[b];
          const dpsB = alignedDepths[b];
          const validB = validMasks[b];
          const normsB = keyframes[b].worldNormals;
          const rgbB = keyframes[b].rgbGrid;
          const lrs = [];
          for (let idx = 0; idx < dpsB.length; idx += 10) {
            if (!validB[idx] || dpsB[idx] < 0.40 || dpsB[idx] > 5.2) continue;
            const pOff = idx * 3;
            const proj = projectWorldPoint(ptsB[pOff], ptsB[pOff + 1], ptsB[pOff + 2], metaA, false);
            if (!proj) continue;
            const nc = clamp(Math.round(proj.fxGrid), 0, colsA - 1);
            const nr = clamp(Math.round(proj.fyGrid), 0, rowsA - 1);
            const offA = (nr * colsA + nc) * 3;
            const dn = normsA[offA] * normsB[pOff] + normsA[offA + 1] * normsB[pOff + 1] + normsA[offA + 2] * normsB[pOff + 2];
            if (dn < 0.60) continue;
            const lA = 0.2126 * rgbA[offA] + 0.7152 * rgbA[offA + 1] + 0.0722 * rgbA[offA + 2];
            const lB = 0.2126 * rgbB[pOff] + 0.7152 * rgbB[pOff + 1] + 0.0722 * rgbB[pOff + 2];
            if (Math.abs(lA - lB) > 0.35) continue;
            const zA = sampleAlignedDepth(metaA, dpsA, validA, proj.fxGrid, proj.fyGrid);
            if (zA !== null) {
              const ratio = zA / proj.zCam;
              if (ratio >= 0.40 && ratio <= 2.50) {
                lrs.push(Math.log(ratio));
              }
            }
          }
          if (lrs.length >= 25) {
            lrs.sort((x, y) => x - y);
            const med = lrs[Math.floor(lrs.length * 0.5)];
            const iqr = lrs[Math.floor(lrs.length * 0.75)] - lrs[Math.floor(lrs.length * 0.25)];
            edges.push({
              a,
              b,
              logRatio: med + (logM[b] - logM[a]),
              w: (Math.min(1.0, lrs.length / 150.0) / (0.04 + iqr)) * baseProx
            });
          }
        }
      }

      for (let it = 0; it < 50; it++) {
        for (let k = 0; k < kCount; k++) {
          let num = 0.0;
          let den = 0.04 / (0.02 + Math.max(0, keyframes[k].meta.medianRelError ?? 0.05));
          if (floorWeight[k] > 0) {
            num += floorWeight[k] * floorAnchor[k];
            den += floorWeight[k];
          }
          for (let ei = 0; ei < edges.length; ei++) {
            const e = edges[ei];
            const resid = (logM[e.a] - logM[e.b]) + e.logRatio;
            const absR = Math.abs(resid);
            const hw = e.w * (absR <= 0.06 ? 1.0 : (0.06 / absR));
            if (e.a === k) {
              num += hw * (logM[e.b] - e.logRatio);
              den += hw;
            } else if (e.b === k) {
              num += hw * (logM[e.a] + e.logRatio);
              den += hw;
            }
          }
          if (den > 1e-6) {
            logM[k] = clamp(num / den, -0.65, 0.65);
          }
        }
      }

      alignedPoints = new Array(kCount);
      alignedDepths = new Array(kCount);
      for (let k = 0; k < kCount; k++) {
        const res = applySpatialAffineDepthTransform(
          keyframes[k].meta,
          rawPoints[k],
          rawDepths[k],
          Math.exp(-logM[k]),
          0.0,
          0.0,
          0.0
        );
        alignedPoints[k] = res.points;
        alignedDepths[k] = res.depths;
      }
    }
  }

  // Stage 2: 4-DOF Scale+Shift+Tilt Bundle Adjustment (10 Gauss-Seidel passes, up to 16 neighbors)
  const sArr = new Float64Array(kCount);
  const tArr = new Float64Array(kCount);
  const guArr = new Float64Array(kCount);
  const gvArr = new Float64Array(kCount);
  for (let k = 0; k < kCount; k++) sArr[k] = Math.exp(-logM[k]);

  if (kCount >= 2) {
    const neighborLists = [];
    for (let k = 0; k < kCount; k++) {
      const scored = [];
      for (let j = 0; j < kCount; j++) {
        if (j === k) continue;
        const pA = keyframes[k].meta.cameraPos;
        const pB = keyframes[j].meta.cameraPos;
        const fA = keyframes[k].meta.cameraFwd;
        const fB = keyframes[j].meta.cameraFwd;
        const camDist = Math.hypot(pA[0] - pB[0], pA[1] - pB[1], pA[2] - pB[2]);
        const fwdDot = fA[0] * fB[0] + fA[1] * fB[1] + fA[2] * fB[2];
        if (camDist < 2.8 && fwdDot > -0.65) {
          scored.push({ idx: j, dist: camDist + Math.acos(clamp(fwdDot, -1, 1)) * 0.6 });
        }
      }
      scored.sort((a, b) => a.dist - b.dist);
      neighborLists.push(scored.slice(0, 24).map(s => s.idx));
    }

    const qualW = keyframes.map(kf => 1.0 / (0.03 + Math.max(0, kf.meta.medianRelError ?? 0.05)));

    for (let iter = 0; iter < 10; iter++) {
      for (let k = 0; k < kCount; k++) {
        const neighbors = neighborLists[k];
        if (!neighbors.length) continue;
        const meta = keyframes[k].meta;
        const normsK = keyframes[k].worldNormals;
        const rgbK = keyframes[k].rgbGrid;
        const rawPts = rawPoints[k];
        const rawDps = rawDepths[k];
        const curDps = alignedDepths[k];
        const valid = validMasks[k];
        const cols = meta.gridCols;
        const rows = meta.gridRows;
        const denomC = Math.max(1, cols - 1);
        const denomR = Math.max(1, rows - 1);
        const obs = [];
        let nbWSum = 0.0;

        for (const j of neighbors) {
          const metaJ = keyframes[j].meta;
          const camDist = Math.hypot(
            meta.cameraPos[0] - metaJ.cameraPos[0],
            meta.cameraPos[1] - metaJ.cameraPos[1],
            meta.cameraPos[2] - metaJ.cameraPos[2]
          );
          const baseProx = 1.0 / (0.35 + camDist * camDist);
          const ptsJ = alignedPoints[j];
          const dpsJ = alignedDepths[j];
          const validJ = validMasks[j];
          const normsJ = keyframes[j].worldNormals;
          const rgbJ = keyframes[j].rgbGrid;
          const qW = qualW[j] * baseProx;
          for (let idx = 0; idx < dpsJ.length; idx += 8) {
            if (!validJ[idx] || dpsJ[idx] < 0.40 || dpsJ[idx] > 5.2) continue;
            const pOff = idx * 3;
            const proj = projectWorldPoint(ptsJ[pOff], ptsJ[pOff + 1], ptsJ[pOff + 2], meta, false);
            if (!proj) continue;
            const nc = clamp(Math.round(proj.fxGrid), 0, cols - 1);
            const nr = clamp(Math.round(proj.fyGrid), 0, rows - 1);
            const offK = (nr * cols + nc) * 3;
            const dn = normsK[offK] * normsJ[pOff] + normsK[offK + 1] * normsJ[pOff + 1] + normsK[offK + 2] * normsJ[pOff + 2];
            if (dn < 0.60) continue;
            const lK = 0.2126 * rgbK[offK] + 0.7152 * rgbK[offK + 1] + 0.0722 * rgbK[offK + 2];
            const lJ = 0.2126 * rgbJ[pOff] + 0.7152 * rgbJ[pOff + 1] + 0.0722 * rgbJ[pOff + 2];
            if (Math.abs(lK - lJ) > 0.35) continue;
            const zCur = sampleAlignedDepth(meta, curDps, valid, proj.fxGrid, proj.fyGrid);
            if (zCur === null) continue;
            const rCur = zCur / proj.zCam;
            if (rCur < 0.55 || rCur > 1.80) continue;
            const zRaw = sampleAlignedDepth(meta, rawDps, valid, proj.fxGrid, proj.fyGrid);
            if (zRaw !== null) {
              const un = clamp(proj.fxGrid, 0, denomC) / denomC - 0.5;
              const vn = clamp(proj.fyGrid, 0, denomR) / denomR - 0.5;
              const iz = 1.0 / zRaw;
              obs.push([iz, 1.0, un * iz, vn * iz, 1.0 / proj.zCam, qW]);
              nbWSum += qW;
            }
          }
        }

        const fObs = floorObsPerKf[k];
        if (fObs.length > 0) {
          const fw = (0.45 * Math.max(200.0, nbWSum)) / fObs.length;
          for (let fi = 0; fi < fObs.length; fi++) {
            const fo = fObs[fi];
            obs.push([fo[0], fo[1], fo[2], fo[3], fo[4], fw]);
          }
        }

        if (obs.length < 40) continue;

        let pS = sArr[k];
        let pT = tArr[k];
        let pU = guArr[k];
        let pV = gvArr[k];
        const sPrior = Math.exp(-logM[k]);
        const w = new Float64Array(obs.length);
        for (let i = 0; i < obs.length; i++) w[i] = obs[i][5];

        for (let hIt = 0; hIt < 3; hIt++) {
          const A = [
            [0, 0, 0, 0],
            [0, 0, 0, 0],
            [0, 0, 0, 0],
            [0, 0, 0, 0]
          ];
          const b = [0, 0, 0, 0];
          let sw = 0.0;
          for (let i = 0; i < obs.length; i++) {
            const wi = w[i];
            const o = obs[i];
            sw += wi;
            for (let r = 0; r < 4; r++) {
              b[r] += wi * o[r] * o[4];
              for (let c = 0; c < 4; c++) {
                A[r][c] += wi * o[r] * o[c];
              }
            }
          }
          if (sw <= 1e-6) break;
          const lS = sw * 0.004;
          const lT = sw * 0.04;
          const lG = sw * 0.008;
          A[0][0] += lS;
          b[0] += lS * sPrior;
          A[1][1] += lT;
          A[2][2] += lG;
          A[3][3] += lG;
          const sol = solve4x4(A, b);
          if (!sol) break;
          pS = clamp(sol[0], 0.50, 1.90);
          pT = clamp(sol[1], -0.18, 0.18);
          pU = clamp(sol[2], -0.50, 0.50);
          pV = clamp(sol[3], -0.50, 0.50);
          for (let i = 0; i < obs.length; i++) {
            const o = obs[i];
            const res = Math.abs(o[4] - (pS * o[0] + pT * o[1] + pU * o[2] + pV * o[3]));
            w[i] = o[5] * (res <= 0.035 ? 1.0 : (0.035 / res));
          }
        }

        const alpha = 0.65;
        sArr[k] = clamp(sArr[k] + (pS - sArr[k]) * alpha, 0.50, 1.90);
        tArr[k] = clamp(tArr[k] + (pT - tArr[k]) * alpha, -0.18, 0.18);
        guArr[k] = clamp(guArr[k] + (pU - guArr[k]) * alpha, -0.50, 0.50);
        gvArr[k] = clamp(gvArr[k] + (pV - gvArr[k]) * alpha, -0.50, 0.50);

        const res = applySpatialAffineDepthTransform(meta, rawPts, rawDps, sArr[k], tArr[k], guArr[k], gvArr[k]);
        alignedPoints[k] = res.points;
        alignedDepths[k] = res.depths;
      }
    }
  }

  const afterStats = measureAlignmentStats(keyframes, alignedPoints, alignedDepths, validMasks, floorY);
  let maxGu = 0, maxGv = 0, maxT = 0;
  for (let k = 0; k < kCount; k++) {
    maxGu = Math.max(maxGu, Math.abs(guArr[k]));
    maxGv = Math.max(maxGv, Math.abs(gvArr[k]));
    maxT = Math.max(maxT, Math.abs(tArr[k]));
  }
  console.error('[Alignment]', JSON.stringify({
    before: beforeStats,
    after: afterStats,
    maxGu: Number(maxGu.toFixed(3)),
    maxGv: Number(maxGv.toFixed(3)),
    maxT: Number(maxT.toFixed(3))
  }));

  return keyframes.map((kf, k) => ({
    kf,
    depths: alignedDepths[k],
    points: alignedPoints[k],
    validMask: filtered[k].validMask,
    weightScale: 1.0
  }));
}

export function alignDepthOnlyFrames(depthOnlyFrames, anchorInputs, floorY) {
  if (!depthOnlyFrames || !depthOnlyFrames.length || !anchorInputs || !anchorInputs.length) {
    return [];
  }

  const anchorQualW = anchorInputs.map(a => 1.0 / (0.03 + Math.max(0, a.kf.meta.medianRelError ?? 0.05)));
  const accepted = [];

  for (const df of depthOnlyFrames) {
    const meta = df.meta;
    const cols = meta.gridCols;
    const rows = meta.gridRows;
    const count = cols * rows;
    if (cols <= 0 || rows <= 0 || df.worldNormals.length !== count * 3 || df.rgbGrid.length !== count * 3) {
      continue;
    }

    const filteredDf = filterKeyframeGrid(df);
    const rawPts = filteredDf.points;
    const rawDps = filteredDf.depths;
    const valid = filteredDf.validMask;
    const normsD = df.worldNormals;
    const rgbD = df.rgbGrid;

    // Up to 6 nearest already-aligned textured anchor keyframes
    const scoredAnchors = [];
    for (let j = 0; j < anchorInputs.length; j++) {
      const ak = anchorInputs[j].kf.meta;
      const camDist = Math.hypot(
        meta.cameraPos[0] - ak.cameraPos[0],
        meta.cameraPos[1] - ak.cameraPos[1],
        meta.cameraPos[2] - ak.cameraPos[2]
      );
      const fwdDot =
        meta.cameraFwd[0] * ak.cameraFwd[0] +
        meta.cameraFwd[1] * ak.cameraFwd[1] +
        meta.cameraFwd[2] * ak.cameraFwd[2];
      if (camDist < 2.8 && fwdDot > -0.55) {
        const score = camDist + Math.acos(clamp(fwdDot, -1, 1)) * 0.6;
        scoredAnchors.push({ idx: j, score });
      }
    }
    if (!scoredAnchors.length) continue;
    scoredAnchors.sort((a, b) => a.score - b.score);
    const nearbyAnchors = scoredAnchors.slice(0, 6).map(s => s.idx);

    // Optional flat floor observations (stride 1 on 48x64 ~= stride 2 on 96x128)
    const denomC = Math.max(1, cols - 1);
    const denomR = Math.max(1, rows - 1);
    const cy = meta.cameraPos[1];
    const lms = [];
    const floorObs = [];
    for (let r = 0; r < rows; r++) {
      const vn = r / denomR - 0.5;
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (i >= rawDps.length || !valid[i]) continue;
        const z = rawDps[i];
        if (z < 0.40 || z > 5.2) continue;
        const py = rawPts[i * 3 + 1];
        if (normsD[i * 3 + 1] <= 0.75 || Math.abs(py - floorY) > 0.45) continue;
        const dy = cy - py;
        const tdy = cy - floorY;
        if (dy <= 0.30 || tdy <= 0.30) continue;
        const mult = tdy / dy;
        if (mult >= 0.65 && mult <= 1.55) {
          lms.push(Math.log(mult));
          const un = c / denomC - 0.5;
          const iz = 1.0 / z;
          floorObs.push([iz, 1.0, un * iz, vn * iz, 1.0 / (z * mult)]);
        }
      }
    }
    let validFloorObs = [];
    if (lms.length >= 400) {
      lms.sort((a, b) => a - b);
      const iqr = lms[Math.floor(lms.length * 0.75)] - lms[Math.floor(lms.length * 0.25)];
      if (iqr < 0.15) validFloorObs = floorObs;
    }

    // Pass 1: Median Log-Scale initialization
    const initLogs = [];
    for (const aIdx of nearbyAnchors) {
      const anchor = anchorInputs[aIdx];
      const kfA = anchor.kf;
      const ptsA = anchor.points;
      const dpsA = anchor.depths;
      const validA = anchor.validMask;
      const normsA = kfA.worldNormals;
      const rgbA = kfA.rgbGrid;
      const limitA = Math.min(dpsA.length, validA.length);
      for (let idx = 0; idx < limitA; idx += 10) {
        if (!validA[idx] || dpsA[idx] < 0.40 || dpsA[idx] > 5.2) continue;
        const pOff = idx * 3;
        const proj = projectWorldPoint(ptsA[pOff], ptsA[pOff + 1], ptsA[pOff + 2], meta, false);
        if (!proj) continue;
        const nc = clamp(Math.round(proj.fxGrid), 0, cols - 1);
        const nr = clamp(Math.round(proj.fyGrid), 0, rows - 1);
        const offD = (nr * cols + nc) * 3;
        const dn = normsD[offD] * normsA[pOff] + normsD[offD + 1] * normsA[pOff + 1] + normsD[offD + 2] * normsA[pOff + 2];
        if (dn < 0.60) continue;
        const lD = 0.2126 * rgbD[offD] + 0.7152 * rgbD[offD + 1] + 0.0722 * rgbD[offD + 2];
        const lA = 0.2126 * rgbA[pOff] + 0.7152 * rgbA[pOff + 1] + 0.0722 * rgbA[pOff + 2];
        if (Math.abs(lD - lA) > 0.35) continue;
        const zRaw = sampleAlignedDepth(meta, rawDps, valid, proj.fxGrid, proj.fyGrid);
        if (zRaw !== null) {
          const ratio = zRaw / proj.zCam;
          if (ratio >= 0.40 && ratio <= 2.50) {
            initLogs.push(Math.log(ratio));
          }
        }
      }
    }
    if (initLogs.length < 20) continue;
    initLogs.sort((a, b) => a - b);
    const s0 = clamp(Math.exp(initLogs[Math.floor(initLogs.length * 0.5)]), 0.55, 1.80);

    let curScale = s0;
    let curT = 0.0;
    let curGu = 0.0;
    let curGv = 0.0;
    let initRes = applySpatialAffineDepthTransform(meta, rawPts, rawDps, curScale, 0.0, 0.0, 0.0);
    let curPts = initRes.points;
    let curDps = initRes.depths;

    // Pass 2: 2 outer passes x 3 IRLS iterations of 4-DOF Huber-Ridge Fit
    let fitOk = true;
    for (let pass = 0; pass < 2; pass++) {
      const obs = [];
      let nbWSum = 0.0;
      for (const aIdx of nearbyAnchors) {
        const anchor = anchorInputs[aIdx];
        const kfA = anchor.kf;
        const metaA = kfA.meta;
        const camDist = Math.hypot(
          meta.cameraPos[0] - metaA.cameraPos[0],
          meta.cameraPos[1] - metaA.cameraPos[1],
          meta.cameraPos[2] - metaA.cameraPos[2]
        );
        const baseProx = 1.0 / (0.35 + camDist * camDist);
        const qW = anchorQualW[aIdx] * baseProx;
        const ptsA = anchor.points;
        const dpsA = anchor.depths;
        const validA = anchor.validMask;
        const normsA = kfA.worldNormals;
        const rgbA = kfA.rgbGrid;
        const limitA = Math.min(dpsA.length, validA.length);
        for (let idx = 0; idx < limitA; idx += 8) {
          if (!validA[idx] || dpsA[idx] < 0.40 || dpsA[idx] > 5.2) continue;
          const pOff = idx * 3;
          const proj = projectWorldPoint(ptsA[pOff], ptsA[pOff + 1], ptsA[pOff + 2], meta, false);
          if (!proj) continue;
          const nc = clamp(Math.round(proj.fxGrid), 0, cols - 1);
          const nr = clamp(Math.round(proj.fyGrid), 0, rows - 1);
          const offD = (nr * cols + nc) * 3;
          const dn = normsD[offD] * normsA[pOff] + normsD[offD + 1] * normsA[pOff + 1] + normsD[offD + 2] * normsA[pOff + 2];
          if (dn < 0.60) continue;
          const lD = 0.2126 * rgbD[offD] + 0.7152 * rgbD[offD + 1] + 0.0722 * rgbD[offD + 2];
          const lA = 0.2126 * rgbA[pOff] + 0.7152 * rgbA[pOff + 1] + 0.0722 * rgbA[pOff + 2];
          if (Math.abs(lD - lA) > 0.35) continue;
          const zCur = sampleAlignedDepth(meta, curDps, valid, proj.fxGrid, proj.fyGrid);
          if (zCur === null) continue;
          const rCur = zCur / proj.zCam;
          if (rCur < 0.55 || rCur > 1.80) continue;
          const zRaw = sampleAlignedDepth(meta, rawDps, valid, proj.fxGrid, proj.fyGrid);
          if (zRaw !== null) {
            const un = clamp(proj.fxGrid, 0, denomC) / denomC - 0.5;
            const vn = clamp(proj.fyGrid, 0, denomR) / denomR - 0.5;
            const iz = 1.0 / zRaw;
            obs.push([iz, 1.0, un * iz, vn * iz, 1.0 / proj.zCam, qW]);
            nbWSum += qW;
          }
        }
      }

      if (validFloorObs.length > 0) {
        const fw = (0.45 * Math.max(200.0, nbWSum)) / validFloorObs.length;
        for (let fi = 0; fi < validFloorObs.length; fi++) {
          const fo = validFloorObs[fi];
          obs.push([fo[0], fo[1], fo[2], fo[3], fo[4], fw]);
        }
      }

      if (obs.length < 35) {
        fitOk = false;
        break;
      }

      let pS = curScale;
      let pT = curT;
      let pU = curGu;
      let pV = curGv;
      const w = new Float64Array(obs.length);
      for (let i = 0; i < obs.length; i++) w[i] = obs[i][5];

      for (let hIt = 0; hIt < 3; hIt++) {
        const A = [
          [0, 0, 0, 0],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
          [0, 0, 0, 0]
        ];
        const b = [0, 0, 0, 0];
        let sw = 0.0;
        for (let i = 0; i < obs.length; i++) {
          const wi = w[i];
          const o = obs[i];
          sw += wi;
          for (let r = 0; r < 4; r++) {
            b[r] += wi * o[r] * o[4];
            for (let c = 0; c < 4; c++) {
              A[r][c] += wi * o[r] * o[c];
            }
          }
        }
        if (sw <= 1e-6) break;
        const lS = sw * 0.004;
        const lT = sw * 0.04;
        const lG = sw * 0.008;
        A[0][0] += lS;
        b[0] += lS * s0;
        A[1][1] += lT;
        A[2][2] += lG;
        A[3][3] += lG;
        const sol = solve4x4(A, b);
        if (!sol) break;
        pS = clamp(sol[0], 0.55, 1.80);
        pT = clamp(sol[1], -0.15, 0.15);
        pU = clamp(sol[2], -0.40, 0.40);
        pV = clamp(sol[3], -0.40, 0.40);
        for (let i = 0; i < obs.length; i++) {
          const o = obs[i];
          const res = Math.abs(o[4] - (pS * o[0] + pT * o[1] + pU * o[2] + pV * o[3]));
          w[i] = o[5] * (res <= 0.035 ? 1.0 : (0.035 / res));
        }
      }

      curScale = pS;
      curT = pT;
      curGu = pU;
      curGv = pV;
      initRes = applySpatialAffineDepthTransform(meta, rawPts, rawDps, curScale, curT, curGu, curGv);
      curPts = initRes.points;
      curDps = initRes.depths;
    }

    if (!fitOk) continue;

    // Post-Alignment Quality Gate
    const resids = [];
    for (const aIdx of nearbyAnchors) {
      const anchor = anchorInputs[aIdx];
      const kfA = anchor.kf;
      const ptsA = anchor.points;
      const dpsA = anchor.depths;
      const validA = anchor.validMask;
      const normsA = kfA.worldNormals;
      const rgbA = kfA.rgbGrid;
      const limitA = Math.min(dpsA.length, validA.length);
      for (let idx = 0; idx < limitA; idx += 12) {
        if (!validA[idx] || dpsA[idx] < 0.40 || dpsA[idx] > 5.2) continue;
        const pOff = idx * 3;
        const proj = projectWorldPoint(ptsA[pOff], ptsA[pOff + 1], ptsA[pOff + 2], meta, false);
        if (!proj) continue;
        const nc = clamp(Math.round(proj.fxGrid), 0, cols - 1);
        const nr = clamp(Math.round(proj.fyGrid), 0, rows - 1);
        const offD = (nr * cols + nc) * 3;
        const dn = normsD[offD] * normsA[pOff] + normsD[offD + 1] * normsA[pOff + 1] + normsD[offD + 2] * normsA[pOff + 2];
        if (dn < 0.60) continue;
        const lD = 0.2126 * rgbD[offD] + 0.7152 * rgbD[offD + 1] + 0.0722 * rgbD[offD + 2];
        const lA = 0.2126 * rgbA[pOff] + 0.7152 * rgbA[pOff + 1] + 0.0722 * rgbA[pOff + 2];
        if (Math.abs(lD - lA) > 0.35) continue;
        const zAligned = sampleAlignedDepth(meta, curDps, valid, proj.fxGrid, proj.fyGrid);
        if (zAligned !== null) {
          resids.push(Math.abs(zAligned - proj.zCam) / proj.zCam);
        }
      }
    }
    if (resids.length < 35) continue;
    resids.sort((a, b) => a - b);
    if (resids[Math.floor(resids.length * 0.5)] > 0.09) continue;

    accepted.push({
      kf: df,
      depths: curDps,
      points: curPts,
      validMask: valid,
      weightScale: 0.65
    });
  }

  return accepted;
}

const OUTSIDE_CLIP_M = 0.24;
// A real wall the outline missed is kept up to this far outside it. Farther out it may be a mirror or another room.
const OUTSIDE_KEEP_M = 0.80;
const OUTSIDE_KEEP_MIN_VIEWS = 3;
const OUTSIDE_CELL_M = 0.15;

function outsideCellKey(x, y, z) {
  return `${Math.floor(x / OUTSIDE_CELL_M)},${Math.floor(y / OUTSIDE_CELL_M)},${Math.floor(z / OUTSIDE_CELL_M)}`;
}

/** Counts how many different views measured a surface in each cell that lies just outside the outline. */
function countViewsOutsidePolygon(inputs, polygon, walls) {
  const cells = new Map();
  inputs.forEach((input, viewIdx) => {
    for (let i = 0; i < input.depths.length; i++) {
      if (!input.validMask[i]) continue;
      const px = input.points[i * 3], pz = input.points[i * 3 + 2];
      if (pointInsidePolygon2D(px, pz, polygon)) continue;
      const wallDist = minWallDistance2D(px, pz, walls);
      if (wallDist <= OUTSIDE_CLIP_M - OUTSIDE_CELL_M || wallDist > OUTSIDE_KEEP_M + OUTSIDE_CELL_M) continue;
      const key = outsideCellKey(px, input.points[i * 3 + 1], pz);
      const cell = cells.get(key);
      if (!cell) cells.set(key, { views: 1, lastView: viewIdx });
      else if (cell.lastView !== viewIdx) {
        cell.views += 1;
        cell.lastView = viewIdx;
      }
    }
  });
  return cells;
}

function makeTSDFBlock() {
  const tsdf = new Float32Array(BLOCK_VOXELS);
  tsdf.fill(1.0);
  return {
    tsdf,
    weight: new Float32Array(BLOCK_VOXELS),
    colorR: new Float32Array(BLOCK_VOXELS),
    colorG: new Float32Array(BLOCK_VOXELS),
    colorB: new Float32Array(BLOCK_VOXELS),
    colorWeight: new Float32Array(BLOCK_VOXELS)
  };
}

/** With `triangleArea`, a part's size is its area in triangles of that area, so finer triangles do not count for more. */
function removeSmallIslands(indices, vertices, walls, floorY, ceilingY, minTriangles = 36, triangleArea = 0) {
  const vertexCount = Math.floor(vertices.length / 3);
  const triCount = Math.floor(indices.length / 3);
  if (triCount < 10 || vertexCount <= 0) return [];

  const vertToTris = Array.from({ length: vertexCount }, () => []);
  for (let t = 0; t < triCount; t++) {
    const base = t * 3;
    vertToTris[indices[base]].push(t);
    vertToTris[indices[base + 1]].push(t);
    vertToTris[indices[base + 2]].push(t);
  }

  const visited = new Uint8Array(triCount);
  const keepTri = new Uint8Array(triCount);
  let largestComp = [];

  for (let startTri = 0; startTri < triCount; startTri++) {
    if (visited[startTri]) continue;
    visited[startTri] = 1;
    const queue = [startTri];
    let head = 0;
    while (head < queue.length) {
      const t = queue[head++];
      const base = t * 3;
      for (let k = 0; k < 3; k++) {
        const v = indices[base + k];
        const nbs = vertToTris[v];
        for (let ni = 0; ni < nbs.length; ni++) {
          const nb = nbs[ni];
          if (!visited[nb]) {
            visited[nb] = 1;
            queue.push(nb);
          }
        }
      }
    }

    let size = queue.length;
    if (triangleArea > 0) {
      let area = 0;
      for (const t of queue) area += triangleAreaAt(indices, vertices, t);
      size = area / triangleArea;
    }
    let shouldKeep = size >= minTriangles;
    if (shouldKeep && size < 90) {
      let minY = Number.MAX_VALUE;
      let maxY = -Number.MAX_VALUE;
      let minWD = Number.MAX_VALUE;
      for (let ci = 0; ci < queue.length; ci++) {
        const base = queue[ci] * 3;
        for (let k = 0; k < 3; k++) {
          const vOff = indices[base + k] * 3;
          const px = vertices[vOff], py = vertices[vOff + 1], pz = vertices[vOff + 2];
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
          const wd = minWallDistance2D(px, pz, walls);
          if (wd < minWD) minWD = wd;
        }
      }
      if (minY > floorY + 0.25 && maxY < ceilingY - 0.15 && minWD > 0.28) {
        shouldKeep = false;
      }
    }

    if (shouldKeep) {
      for (let ci = 0; ci < queue.length; ci++) keepTri[queue[ci]] = 1;
    } else if (queue.length > largestComp.length) {
      largestComp = queue;
    }
  }

  let keptAny = false;
  for (let t = 0; t < triCount; t++) if (keepTri[t]) { keptAny = true; break; }
  if (!keptAny && largestComp.length >= 10) {
    for (let ci = 0; ci < largestComp.length; ci++) keepTri[largestComp[ci]] = 1;
  }

  const out = [];
  for (let t = 0; t < triCount; t++) {
    if (!keepTri[t]) continue;
    const base = t * 3;
    out.push(indices[base], indices[base + 1], indices[base + 2]);
  }
  return out;
}

/**
 * Depth points above the ceiling, at spots where at least two frames saw the ceiling itself, are depth errors: photos of
 * a plain ceiling give poor depth. Points over spots without a seen ceiling stay, in case part of the room is higher.
 */
export function dropPointsAboveCeiling(inputs, floorY, ceilingHeight) {
  const CELL = 0.30;
  const ceilingY = floorY + ceilingHeight;
  const keyAt = (x, z) => `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`;

  const firstFrame = new Map();
  const confirmed = new Set();
  inputs.forEach((input, k) => {
    const { points, validMask } = input;
    const normals = input.kf.worldNormals;
    for (let i = 0; i < validMask.length; i++) {
      if (!validMask[i] || normals[i * 3 + 1] > -0.7) continue;
      if (Math.abs(points[i * 3 + 1] - ceilingY) >= 0.12) continue;
      const key = keyAt(points[i * 3], points[i * 3 + 2]);
      const seenBy = firstFrame.get(key);
      if (seenBy === undefined) firstFrame.set(key, k);
      else if (seenBy !== k) confirmed.add(key);
    }
  });
  if (!confirmed.size) return inputs;

  const covered = new Set();
  for (const key of confirmed) {
    const [cx, cz] = key.split(',').map(Number);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) covered.add(`${cx + dx},${cz + dz}`);
    }
  }

  return inputs.map(input => {
    const { points } = input;
    let validMask = null;
    for (let i = 0; i < input.validMask.length; i++) {
      if (!input.validMask[i] || points[i * 3 + 1] <= ceilingY + 0.20) continue;
      if (!covered.has(keyAt(points[i * 3], points[i * 3 + 2]))) continue;
      validMask ??= input.validMask.slice();
      validMask[i] = 0;
    }
    return validMask ? { ...input, validMask } : input;
  });
}

function triangleAreaAt(indices, vertices, t) {
  const a = indices[t * 3] * 3, b = indices[t * 3 + 1] * 3, c = indices[t * 3 + 2] * 3;
  const ux = vertices[b] - vertices[a], uy = vertices[b + 1] - vertices[a + 1], uz = vertices[b + 2] - vertices[a + 2];
  const vx = vertices[c] - vertices[a], vy = vertices[c + 1] - vertices[a + 1], vz = vertices[c + 2] - vertices[a + 2];
  return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
}

// Finer detail for furniture, used by the cloud worker only. Needs `input.kf.fineDepth`.
/** How many fine cells fit along one `VOXEL_SIZE` cell in the fine pass: 2 gives 2.5 cm, 4 gives 1.25 cm. */
const FINE_FACTOR = Number(process.env.SCANSPACE_FINE_FACTOR) === 4 ? 4 : 2;
const FINE_VOXEL_SIZE = VOXEL_SIZE / FINE_FACTOR;
const FINE_TRUNC_POS = 0.08;
const FINE_TRUNC_NEG = 0.10;
// Within the first distance of a wall, the floor or the ceiling nothing changes; from the second on it is all fine.
const FINE_ZONE_START_M = 0.08;
const FINE_ZONE_FULL_M = 0.12;
const FINE_MIN_WEIGHT = 0.25;
const FINE_HIDDEN_PHOTOS = 3;
// A fine surface needs this many photos whose depth puts it within FINE_SUPPORT_M; one photo alone (a shard) keeps
// the coarse surface there instead (0 turns it off)
const FINE_MIN_VIEWS = Number(process.env.SCANSPACE_FINE_MIN_VIEWS ?? 0);
const FINE_SUPPORT_M = 0.03;
// Relative depth step between four neighbouring fine samples above which they are a depth edge (0 turns it off)
const FINE_FLY_JUMP = Number(process.env.SCANSPACE_FINE_FLY_JUMP ?? 0.06);

/**
 * The fine depth of one photo, moved by the same correction that alignment gave the coarse depth:
 * 1 / aligned = (s + gu * u + gv * v) / depth + t, solved here by least squares.
 */
function alignFineDepth(input) {
  const { kf } = input;
  const fine = kf.fineDepth;
  const { gridCols: cols, gridRows: rows, padX, fitWidth } = kf.meta;
  if (!fine) return null;
  const imageU = c => (8.0 + ((c + 0.5) / cols) * (fitWidth - 16.0)) / fitWidth - 0.5;
  const imageV = r => (8.0 + ((r + 0.5) / rows) * (MODEL_HEIGHT - 16.0)) / MODEL_HEIGHT - 0.5;

  const A = Array.from({ length: 4 }, () => new Array(4).fill(0));
  const b = new Array(4).fill(0);
  let used = 0;
  for (let r = 0; r < rows; r += 2) {
    for (let c = 0; c < cols; c += 2) {
      const i = r * cols + c;
      const from = kf.depths[i], to = input.depths[i];
      if (!input.validMask[i] || !(from > 0.3) || !(to > 0.3)) continue;
      const row = [1 / from, 1, imageU(c) / from, imageV(r) / from];
      for (let x = 0; x < 4; x++) {
        b[x] += row[x] / to;
        for (let y = 0; y < 4; y++) A[x][y] += row[x] * row[y];
      }
      used++;
    }
  }
  if (used < 60) return null;
  for (let x = 0; x < 4; x++) A[x][x] += 1e-6 * used;
  const fit = solve4x4(A, b);
  if (!fit) return null;

  const { cols: fCols, rows: fRows, depths } = fine;
  const out = new Float32Array(fCols * fRows);
  for (let r = 0; r < fRows; r++) {
    for (let c = 0; c < fCols; c++) {
      const i = r * fCols + c;
      const z = depths[i];
      if (!(z > 0.3)) continue;
      // Next to a depth step the value may belong to neither side
      const left = c > 0 ? depths[i - 1] : z, right = c + 1 < fCols ? depths[i + 1] : z;
      const up = r > 0 ? depths[i - fCols] : z, down = r + 1 < fRows ? depths[i + fCols] : z;
      if (Math.max(Math.abs(left - z), Math.abs(right - z), Math.abs(up - z), Math.abs(down - z)) > 0.08 * z) continue;
      const u = (c + 0.5) / fCols - 0.5, v = (r + 0.5) / fRows - 0.5;
      const inverse = (fit[0] + fit[2] * u + fit[3] * v) / z + fit[1];
      const aligned = inverse > 0 ? 1 / inverse : 0;
      if (aligned >= 0.40 && aligned <= 5.2) out[i] = aligned;
    }
  }
  return { cols: fCols, rows: fRows, depths: out, padX, fitWidth };
}

/** Photo position (0..1, upright) to sensor pixels. The inverse of `sensorToModel`. */
function uprightToSensor(u, v, meta) {
  const { imageWidth: w, imageHeight: h, orientation } = meta;
  switch (orientation) {
    case 6: return [v * w, (1.0 - u) * h];
    case 8: return [(1.0 - v) * w, u * h];
    case 3: return [(1.0 - u) * w, (1.0 - v) * h];
    default: return [u * w, v * h];
  }
}

/**
 * Doubles the volume's resolution. Near walls, floor and ceiling it keeps the coarse values; elsewhere the fine depth
 * replaces them where it saw the spot. Returns the new blocks by key, each as [block, bx, by, bz].
 */
function refineVolume(blockEntries, sampleCoarse, inputs, walls, polygon, floorY, ceilingY) {
  const vs = FINE_VOXEL_SIZE;
  const blockSize = vs * BLOCK_DIM;
  const fineBlocks = new Map();
  const addBlock = (bx, by, bz) => {
    const key = blockKeyInt(bx, by, bz);
    if (!fineBlocks.has(key)) fineBlocks.set(key, [makeTSDFBlock(), bx, by, bz]);
  };
  const fineShare = (x, y, z) => {
    const vertical = Math.min(y - floorY, ceilingY - y);
    if (vertical <= FINE_ZONE_START_M || !pointInsidePolygon2D(x, z, polygon)) return 0;
    const distance = Math.min(vertical, minWallDistance2D(x, z, walls));
    return clamp((distance - FINE_ZONE_START_M) / (FINE_ZONE_FULL_M - FINE_ZONE_START_M), 0, 1);
  };

  // Blocks around the coarse surface
  for (const [block, bx, by, bz] of blockEntries) {
    for (let i = 0; i < BLOCK_VOXELS; i++) {
      if (block.weight[i] < 0.18 || Math.abs(block.tsdf[i]) > 0.7) continue;
      const gx = bx * BLOCK_DIM + (i & 7), gy = by * BLOCK_DIM + ((i >> 3) & 7), gz = bz * BLOCK_DIM + (i >> 6);
      // The fine blocks this coarse cell reaches into
      for (let fbx = Math.floor((gx * FINE_FACTOR) / BLOCK_DIM); fbx <= Math.floor((gx * FINE_FACTOR + FINE_FACTOR - 1) / BLOCK_DIM); fbx++) {
        for (let fby = Math.floor((gy * FINE_FACTOR) / BLOCK_DIM); fby <= Math.floor((gy * FINE_FACTOR + FINE_FACTOR - 1) / BLOCK_DIM); fby++) {
          for (let fbz = Math.floor((gz * FINE_FACTOR) / BLOCK_DIM); fbz <= Math.floor((gz * FINE_FACTOR + FINE_FACTOR - 1) / BLOCK_DIM); fbz++) {
            addBlock(fbx, fby, fbz);
          }
        }
      }
    }
  }

  const views = [];
  for (const input of inputs) {
    const depth = alignFineDepth(input);
    if (!depth) continue;
    const meta = input.kf.meta;
    const [fx, , , , fy, , cx, cy] = meta.intrinsics;
    const T = meta.cameraTransform;
    views.push({ depth, meta, fx, fy, cx, cy });

    // Blocks around furniture that only the fine depth shows
    for (let r = 1; r < depth.rows; r += 3) {
      for (let c = 1; c < depth.cols; c += 3) {
        const z = depth.depths[r * depth.cols + c];
        if (!(z > 0)) continue;
        const [su, sv] = uprightToSensor((c + 0.5) / depth.cols, (r + 0.5) / depth.rows, meta);
        const x = ((su - cx) / fx) * z, y = ((cy - sv) / fy) * z;
        const wx = T[0] * x + T[4] * y - T[8] * z + T[12];
        const wy = T[1] * x + T[5] * y - T[9] * z + T[13];
        const wz = T[2] * x + T[6] * y - T[10] * z + T[14];
        if (fineShare(wx, wy, wz) <= 0) continue;
        for (let s = 0; s < 8; s++) {
          addBlock(
            Math.floor((wx + (s & 1 ? 0.05 : -0.05)) / blockSize),
            Math.floor((wy + (s & 2 ? 0.05 : -0.05)) / blockSize),
            Math.floor((wz + (s & 4 ? 0.05 : -0.05)) / blockSize)
          );
        }
      }
    }
  }

  const share = new Float32Array(BLOCK_VOXELS);
  const sumT = new Float32Array(BLOCK_VOXELS);
  const sumW = new Float32Array(BLOCK_VOXELS);
  const hiddenIn = new Uint8Array(BLOCK_VOXELS);
  const support = new Uint8Array(BLOCK_VOXELS);
  for (const [block, bx, by, bz] of fineBlocks.values()) {
    share.fill(0); sumT.fill(0); sumW.fill(0); hiddenIn.fill(0); support.fill(0);
    let anyFine = false;
    for (let i = 0; i < BLOCK_VOXELS; i++) {
      const gx = bx * BLOCK_DIM + (i & 7), gy = by * BLOCK_DIM + ((i >> 3) & 7), gz = bz * BLOCK_DIM + (i >> 6);
      share[i] = fineShare((gx + 0.5) * vs, (gy + 0.5) * vs, (gz + 0.5) * vs);
      if (share[i] > 0) anyFine = true;

      // Coarse value between the eight nearest coarse voxels; the nearest one decides if the spot counts as seen
      const nearest = sampleCoarse(Math.floor(gx / FINE_FACTOR), Math.floor(gy / FINE_FACTOR), Math.floor(gz / FINE_FACTOR));
      if (!nearest || nearest.weight < 0.18) continue;
      const cx0 = (gx + 0.5) / FINE_FACTOR - 0.5, cy0 = (gy + 0.5) / FINE_FACTOR - 0.5, cz0 = (gz + 0.5) / FINE_FACTOR - 0.5;
      const ix = Math.floor(cx0), iy = Math.floor(cy0), iz = Math.floor(cz0);
      const tx = cx0 - ix, ty = cy0 - iy, tz = cz0 - iz;
      let t = 0, w = 0;
      for (let s = 0; s < 8; s++) {
        const near = sampleCoarse(ix + (s & 1), iy + ((s >> 1) & 1), iz + ((s >> 2) & 1));
        if (!near || near.weight < 0.18) continue;
        const part = (s & 1 ? tx : 1 - tx) * (s & 2 ? ty : 1 - ty) * (s & 4 ? tz : 1 - tz);
        t += near.tsdf * part;
        w += part;
      }
      if (w <= 0) continue;
      block.tsdf[i] = t / w;
      block.weight[i] = nearest.weight;
      block.colorR[i] = nearest.rgb[0];
      block.colorG[i] = nearest.rgb[1];
      block.colorB[i] = nearest.rgb[2];
      block.colorWeight[i] = 1;
    }
    if (!anyFine) continue;

    const centerX = (bx + 0.5) * blockSize, centerY = (by + 0.5) * blockSize, centerZ = (bz + 0.5) * blockSize;
    for (const { depth, meta, fx, fy, cx, cy } of views) {
      const m = meta.invCameraTransform;
      const ccx = m[0] * centerX + m[4] * centerY + m[8] * centerZ + m[12];
      const ccy = m[1] * centerX + m[5] * centerY + m[9] * centerZ + m[13];
      const ccz = -(m[2] * centerX + m[6] * centerY + m[10] * centerZ + m[14]);
      if (ccz < 0.3 || ccz > 5.2 || Math.abs(ccx) > ccz + 0.3 || Math.abs(ccy) > ccz + 0.3) continue;
      const imgW = meta.imageWidth, imgH = meta.imageHeight;
      // Skipped whole when every voxel centre fails the same near or image-edge test below (each is a half-space in
      // camera space, so the block's 8 corner voxels decide it): the same samples, fewer projections
      {
        const x0 = (bx * BLOCK_DIM + 0.5) * vs, y0 = (by * BLOCK_DIM + 0.5) * vs, z0 = (bz * BLOCK_DIM + 0.5) * vs;
        const d = 7 * vs;
        let allNear = true, allL = true, allR = true, allT = true, allB = true, inFront = true;
        for (let corner = 0; corner < 8; corner++) {
          const px = x0 + ((corner & 1) ? d : 0), py = y0 + ((corner & 2) ? d : 0), pz = z0 + ((corner & 4) ? d : 0);
          const qx = m[0] * px + m[4] * py + m[8] * pz + m[12];
          const qy = m[1] * px + m[5] * py + m[9] * pz + m[13];
          const zq = -(m[2] * px + m[6] * py + m[10] * pz + m[14]);
          if (zq >= 0.34) allNear = false;
          if (zq <= 0.01) { inFront = false; continue; }
          if (fx * qx + (cx - 3.5) * zq >= 0) allL = false;
          if (fx * qx + (cx - (imgW - 3.5)) * zq <= 0) allR = false;
          if ((cy - 3.5) * zq - fy * qy >= 0) allT = false;
          if ((cy - (imgH - 3.5)) * zq - fy * qy <= 0) allB = false;
        }
        if (allNear || (inFront && (allL || allR || allT || allB))) continue;
      }
      const orientation = meta.orientation, fitW = meta.fitWidth, padX = meta.padX;

      for (let i = 0; i < BLOCK_VOXELS; i++) {
        if (share[i] <= 0) continue;
        const x = (bx * BLOCK_DIM + (i & 7) + 0.5) * vs;
        const y = (by * BLOCK_DIM + ((i >> 3) & 7) + 0.5) * vs;
        const z = (bz * BLOCK_DIM + (i >> 6) + 0.5) * vs;
        const zCam = -(m[2] * x + m[6] * y + m[10] * z + m[14]);
        if (zCam < 0.35) continue;
        const su = fx * ((m[0] * x + m[4] * y + m[8] * z + m[12]) / zCam) + cx;
        const sv = cy - fy * ((m[1] * x + m[5] * y + m[9] * z + m[13]) / zCam);
        if (su < 4 || su > imgW - 4 || sv < 4 || sv > imgH - 4) continue;
        // (sensorToModel, written out)
        let mx, my;
        if (orientation === 6) { mx = padX + (1.0 - sv / imgH) * fitW; my = (su / imgW) * MODEL_HEIGHT; }
        else if (orientation === 8) { mx = padX + (sv / imgH) * fitW; my = (1.0 - su / imgW) * MODEL_HEIGHT; }
        else if (orientation === 3) { mx = (1.0 - su / imgW) * MODEL_WIDTH; my = (1.0 - sv / imgH) * MODEL_HEIGHT; }
        else { mx = (su / imgW) * MODEL_WIDTH; my = (sv / imgH) * MODEL_HEIGHT; }
        const gx = ((mx - depth.padX) / depth.fitWidth) * depth.cols - 0.5;
        const gy = (my / MODEL_HEIGHT) * depth.rows - 0.5;
        const c0 = Math.floor(gx), r0 = Math.floor(gy);
        if (c0 < 0 || r0 < 0 || c0 + 1 >= depth.cols || r0 + 1 >= depth.rows) continue;
        const i00 = r0 * depth.cols + c0;
        const z00 = depth.depths[i00], z10 = depth.depths[i00 + 1];
        const z01 = depth.depths[i00 + depth.cols], z11 = depth.depths[i00 + depth.cols + 1];
        if (!(z00 > 0 && z10 > 0 && z01 > 0 && z11 > 0)) continue;
        // Across an object's edge (or a surface seen nearly edge-on) the mean of the four is a point floating in the
        // air between front and back: the spikes and torn sheets around furniture. Such samples are left out.
        if (FINE_FLY_JUMP > 0) {
          const zLo = Math.min(z00, z10, z01, z11);
          if (Math.max(z00, z10, z01, z11) - zLo > FINE_FLY_JUMP * zLo) continue;
        }
        const tx = gx - c0, ty = gy - r0;
        const seen = (z00 * (1 - tx) + z10 * tx) * (1 - ty) + (z01 * (1 - tx) + z11 * tx) * ty;
        const sdf = seen - zCam;
        if (Math.abs(sdf) < FINE_SUPPORT_M && support[i] < 255) support[i]++;
        if (sdf < -FINE_TRUNC_NEG) {
          hiddenIn[i]++;
          continue;
        }
        // Near photos show more detail. A surface seen at a flat angle changes depth quickly between two grid points.
        const slope = Math.max(Math.abs(z10 - z00), Math.abs(z01 - z00)) / (0.01 * zCam);
        // Behind the surface the photo knows less the deeper it goes, so thin parts stay thin.
        const trust = sdf > FINE_TRUNC_POS ? 1 : 1 / (1 + slope);
        const depthFade = clamp((sdf + FINE_TRUNC_NEG) / 0.075, 0.05, 1);
        const w = (trust * depthFade) / (0.4 + 0.35 * zCam * zCam);
        sumT[i] += Math.min(sdf, FINE_TRUNC_POS) * w;
        sumW[i] += w;
      }
    }

    for (let i = 0; i < BLOCK_VOXELS; i++) {
      if (sumW[i] < FINE_MIN_WEIGHT) {
        // Behind a surface in several photos and seen by none: a guess here would add a false back side
        if (hiddenIn[i] >= FINE_HIDDEN_PHOTOS && sumW[i] === 0 && share[i] >= 0.5) block.weight[i] = 0;
        continue;
      }
      const distance = sumT[i] / sumW[i];
      if (FINE_MIN_VIEWS > 0 && support[i] < FINE_MIN_VIEWS && Math.abs(distance) < FINE_SUPPORT_M) continue;
      const t = distance >= 0 ? distance / TRUNC_POS : distance / TRUNC_NEG;
      if (block.weight[i] > 0) {
        block.tsdf[i] += (t - block.tsdf[i]) * share[i];
      } else if (share[i] >= 0.5) {
        block.tsdf[i] = t;
        block.weight[i] = sumW[i];
      }
    }
  }
  return fineBlocks;
}

/** Merges the vertices of each `VOXEL_SIZE` cell whose surface is flat, so walls and cabinet doors stay light. */
function mergeFlatCells(vertices, colors, indices) {
  const vertexCount = vertices.length / 3;
  const cellOf = new Int32Array(vertexCount);
  const cellIds = new Map();
  for (let v = 0; v < vertexCount; v++) {
    const key = cellKeyStr(
      Math.floor(vertices[v * 3] / VOXEL_SIZE),
      Math.floor(vertices[v * 3 + 1] / VOXEL_SIZE),
      Math.floor(vertices[v * 3 + 2] / VOXEL_SIZE)
    );
    if (!cellIds.has(key)) cellIds.set(key, cellIds.size);
    cellOf[v] = cellIds.get(key);
  }

  const cells = Array.from({ length: cellIds.size }, () => ({ n: 0, p: [0, 0, 0], c: [0, 0, 0], normal: [0, 0, 0], area: 0, flat: false, index: -1 }));
  for (let v = 0; v < vertexCount; v++) {
    const cell = cells[cellOf[v]];
    cell.n++;
    for (let k = 0; k < 3; k++) {
      cell.p[k] += vertices[v * 3 + k];
      cell.c[k] += colors[v * 3 + k];
    }
  }
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    const u = [0, 1, 2].map(k => vertices[b + k] - vertices[a + k]);
    const w = [0, 1, 2].map(k => vertices[c + k] - vertices[a + k]);
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const area = Math.hypot(n[0], n[1], n[2]);
    for (const cell of new Set([cellOf[indices[t]], cellOf[indices[t + 1]], cellOf[indices[t + 2]]])) {
      cells[cell].area += area;
      for (let k = 0; k < 3; k++) cells[cell].normal[k] += n[k];
    }
  }
  for (const cell of cells) {
    const length = Math.hypot(...cell.normal);
    for (let k = 0; k < 3; k++) {
      cell.p[k] /= cell.n;
      cell.c[k] /= cell.n;
      cell.normal[k] /= Math.max(length, 1e-9);
    }
    cell.flat = cell.n > 1 && length >= 0.97 * cell.area;
  }
  for (let v = 0; v < vertexCount; v++) {
    const cell = cells[cellOf[v]];
    const offset = [0, 1, 2].reduce((sum, k) => sum + (vertices[v * 3 + k] - cell.p[k]) * cell.normal[k], 0);
    if (Math.abs(offset) > 0.007) cell.flat = false;
  }

  const outVertices = [];
  const outColors = [];
  const remap = new Int32Array(vertexCount);
  for (let v = 0; v < vertexCount; v++) {
    const cell = cells[cellOf[v]];
    if (cell.flat && cell.index >= 0) {
      remap[v] = cell.index;
      continue;
    }
    remap[v] = outVertices.length / 3;
    if (cell.flat) {
      cell.index = remap[v];
      outVertices.push(...cell.p);
      outColors.push(...cell.c);
    } else {
      outVertices.push(vertices[v * 3], vertices[v * 3 + 1], vertices[v * 3 + 2]);
      outColors.push(colors[v * 3], colors[v * 3 + 1], colors[v * 3 + 2]);
    }
  }
  const outIndices = [];
  const seen = new Set();
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = remap[indices[t]], b = remap[indices[t + 1]], c = remap[indices[t + 2]];
    if (a === b || b === c || c === a) continue;
    const key = [a, b, c].sort((x, y) => x - y).join();
    if (seen.has(key)) continue;
    seen.add(key);
    outIndices.push(a, b, c);
  }
  return { vertices: outVertices, colors: outColors, indices: outIndices };
}

/** `fineDetail` doubles the resolution away from walls, floor and ceiling. The cloud worker uses it; the app does not. */
export function reconstructTSDF(inputs, polygon, floorY, ceilingHeight, { fineDetail = false } = {}) {
  if (!inputs.length || polygon.length < 3) return null;
  let minPolyX = Number.MAX_VALUE, maxPolyX = -Number.MAX_VALUE;
  let minPolyZ = Number.MAX_VALUE, maxPolyZ = -Number.MAX_VALUE;
  for (const p of polygon) {
    if (p[0] < minPolyX) minPolyX = p[0];
    if (p[0] > maxPolyX) maxPolyX = p[0];
    if (p[1] < minPolyZ) minPolyZ = p[1];
    if (p[1] > maxPolyZ) maxPolyZ = p[1];
  }

  const ceilingY = floorY + ceilingHeight;
  const minBoundX = minPolyX - 0.45;
  const maxBoundX = maxPolyX + 0.45;
  const minBoundZ = minPolyZ - 0.45;
  const maxBoundZ = maxPolyZ + 0.45;
  const minBoundY = floorY - 0.18;
  const maxBoundY = ceilingY + 0.85;
  const walls = buildWallSegments(polygon);

  let vs = VOXEL_SIZE;
  const invVs = 1.0 / vs;
  let blocks = new Map();
  const blockCoords = new Map();

  // (the block asked for last is skipped without a lookup: rays ask for the same few blocks over and over)
  let lastAllocKey = NaN;
  function allocBlock(bx, by, bz) {
    const key = blockKeyInt(bx, by, bz);
    if (key === lastAllocKey) return;
    lastAllocKey = key;
    if (!blocks.has(key) && blocks.size < MAX_BLOCKS) {
      blocks.set(key, makeTSDFBlock());
      blockCoords.set(key, [bx, by, bz]);
    }
  }

  function sampleVoxel(gx, gy, gz) {
    const bx = gx >> 3, by = gy >> 3, bz = gz >> 3;
    const block = blocks.get(blockKeyInt(bx, by, bz));
    if (!block) return null;
    const idx = ((gz & 7) << 6) | ((gy & 7) << 3) | (gx & 7);
    const w = block.weight[idx];
    if (w <= 0) return null;
    const cw = block.colorWeight[idx];
    const rgb = cw > 1e-4
      ? [block.colorR[idx] / cw, block.colorG[idx] / cw, block.colorB[idx] / cw]
      : [0.78, 0.76, 0.72];
    return { tsdf: block.tsdf[idx], weight: w, rgb };
  }

  // Step A: Sparse active block allocation
  const rayOffsets = [-0.14, -0.07, 0.0, 0.08, 0.16, 0.23];
  for (const input of inputs) {
    const meta = input.kf.meta;
    const [camX, camY, camZ] = meta.cameraPos;
    const count = input.depths.length;
    for (let i = 0; i < count; i++) {
      if (!input.validMask[i]) continue;
      const z = input.depths[i];
      if (z < 0.40 || z > 5.2) continue;
      const pOff = i * 3;
      const px = input.points[pOff], py = input.points[pOff + 1], pz = input.points[pOff + 2];
      if (px < minBoundX || px > maxBoundX || pz < minBoundZ || pz > maxBoundZ || py < minBoundY || py > maxBoundY) {
        continue;
      }
      const rx = px - camX, ry = py - camY, rz = pz - camZ;
      const rayLen = Math.hypot(rx, ry, rz);
      if (rayLen <= 1e-4) continue;
      const dx = rx / rayLen, dy = ry / rayLen, dz = rz / rayLen;

      for (const off of rayOffsets) {
        if (blocks.size >= MAX_BLOCKS) break;
        const gx = Math.floor((px + dx * off) * invVs);
        const gy = Math.floor((py + dy * off) * invVs);
        const gz = Math.floor((pz + dz * off) * invVs);
        const bx = gx >> 3, by = gy >> 3, bz = gz >> 3;
        allocBlock(bx, by, bz);
        const lx = gx & 7, ly = gy & 7, lz = gz & 7;
        if (lx === 0) allocBlock(bx - 1, by, bz); else if (lx === 7) allocBlock(bx + 1, by, bz);
        if (ly === 0) allocBlock(bx, by - 1, bz); else if (ly === 7) allocBlock(bx, by + 1, bz);
        if (lz === 0) allocBlock(bx, by, bz - 1); else if (lz === 7) allocBlock(bx, by, bz + 1);
      }
      if (blocks.size >= MAX_BLOCKS) break;
    }
    if (blocks.size >= MAX_BLOCKS) break;
  }

  if (blocks.size === 0) return null;
  const blockEntries = Array.from(blocks.entries()).map(([k, b]) => [k, b, ...blockCoords.get(k)]);

  // Step B: Projective TSDF + RGB integration
  for (const input of inputs) {
    const kf = input.kf;
    const meta = kf.meta;
    const cols = meta.gridCols, rows = meta.gridRows;
    const intr = meta.intrinsics;
    const fx = intr[0], fy = intr[4], cx = intr[6], cy = intr[7];
    if (fx <= 1 || fy <= 1) continue;
    const m = meta.invCameraTransform;
    const [camX, camY, camZ] = meta.cameraPos;
    const calFactor = 1.0 + meta.medianRelError * 3.5;
    const xMin = meta.padX + 8.0, xMax = meta.padX + meta.fitWidth - 8.0;
    const yMin = 8.0, yMax = MODEL_HEIGHT - 8.0;
    const spanX = Math.max(1.0, xMax - xMin);
    const spanY = Math.max(1.0, yMax - yMin);
    const centerMX = meta.padX + meta.fitWidth * 0.5;
    const halfMX = Math.max(1.0, meta.fitWidth * 0.5);
    const centerMY = MODEL_HEIGHT * 0.5;
    const halfMY = Math.max(1.0, MODEL_HEIGHT * 0.5);
    const imgW = meta.imageWidth, imgH = meta.imageHeight;
    const orientation = meta.orientation, fitW = meta.fitWidth, padX = meta.padX;
    const weightScale = input.weightScale ?? 1.0;

    for (const [, block, bx, by, bz] of blockEntries) {
      const bcX = (bx * BLOCK_DIM + 4.0) * vs;
      const bcY = (by * BLOCK_DIM + 4.0) * vs;
      const bcZ = (bz * BLOCK_DIM + 4.0) * vs;
      const ccx = m[0] * bcX + m[4] * bcY + m[8] * bcZ + m[12];
      const ccy = m[1] * bcX + m[5] * bcY + m[9] * bcZ + m[13];
      const ccz = m[2] * bcX + m[6] * bcY + m[10] * bcZ + m[14];
      const zCamCenter = -ccz;
      if (zCamCenter < 0.15 || zCamCenter > 5.7 ||
          Math.abs(ccx) > zCamCenter * 1.30 + 0.60 ||
          Math.abs(ccy) > zCamCenter * 1.30 + 0.60) {
        continue;
      }
      // A block whose voxel centres all fail the same depth or image-edge test below is skipped whole. Each test is a
      // half-space in camera space (for points in front of the camera), so if the block's 8 corner voxels fail it,
      // every voxel inside does: the same voxels are integrated, only faster. A margin keeps rounding on the safe side.
      {
        const x0 = (bx * BLOCK_DIM + 0.5) * vs, y0 = (by * BLOCK_DIM + 0.5) * vs, z0 = (bz * BLOCK_DIM + 0.5) * vs;
        const d = 7 * vs;
        let allNear = true, allFar = true, allL = true, allR = true, allT = true, allB = true, inFront = true;
        for (let corner = 0; corner < 8; corner++) {
          const px = x0 + ((corner & 1) ? d : 0), py = y0 + ((corner & 2) ? d : 0), pz = z0 + ((corner & 4) ? d : 0);
          const qx = m[0] * px + m[4] * py + m[8] * pz + m[12];
          const qy = m[1] * px + m[5] * py + m[9] * pz + m[13];
          const z = -(m[2] * px + m[6] * py + m[10] * pz + m[14]);
          if (z >= 0.34) allNear = false;
          if (z <= 5.31) allFar = false;
          if (z <= 0.01) { inFront = false; continue; }
          // u < 4 <=> fx*qx + (cx-4)*z < 0, linear in camera coordinates
          if (fx * qx + (cx - 3.5) * z >= 0) allL = false;
          if (fx * qx + (cx - (imgW - 3.5)) * z <= 0) allR = false;
          if ((cy - 3.5) * z - fy * qy >= 0) allT = false;
          if ((cy - (imgH - 3.5)) * z - fy * qy <= 0) allB = false;
        }
        if (allNear || allFar || (inFront && (allL || allR || allT || allB))) continue;
      }

      const baseGX = bx * BLOCK_DIM, baseGY = by * BLOCK_DIM, baseGZ = bz * BLOCK_DIM;
      for (let lz = 0; lz < 8; lz++) {
        const vzPos = (baseGZ + lz + 0.5) * vs;
        for (let ly = 0; ly < 8; ly++) {
          const vyPos = (baseGY + ly + 0.5) * vs;
          for (let lx = 0; lx < 8; lx++) {
            const vxPos = (baseGX + lx + 0.5) * vs;
            const pcx = m[0] * vxPos + m[4] * vyPos + m[8] * vzPos + m[12];
            const pcy = m[1] * vxPos + m[5] * vyPos + m[9] * vzPos + m[13];
            const pcz = m[2] * vxPos + m[6] * vyPos + m[10] * vzPos + m[14];
            const zCam = -pcz;
            if (zCam < 0.35 || zCam > 5.3) continue;

            const u = fx * (pcx / zCam) + cx;
            const v = cy - fy * (pcy / zCam);
            if (u < 4.0 || u > meta.imageWidth - 4.0 || v < 4.0 || v > meta.imageHeight - 4.0) continue;

            // (sensorToModel, written out: no array per voxel)
            let mx, my;
            if (orientation === 6) { mx = padX + (1.0 - v / imgH) * fitW; my = (u / imgW) * MODEL_HEIGHT; }
            else if (orientation === 8) { mx = padX + (v / imgH) * fitW; my = (1.0 - u / imgW) * MODEL_HEIGHT; }
            else if (orientation === 3) { mx = (1.0 - u / imgW) * MODEL_WIDTH; my = (1.0 - v / imgH) * MODEL_HEIGHT; }
            else { mx = (u / imgW) * MODEL_WIDTH; my = (v / imgH) * MODEL_HEIGHT; }
            const fxGrid = ((mx - xMin) / spanX) * cols - 0.5;
            const fyGrid = ((my - yMin) / spanY) * rows - 0.5;
            if (fxGrid < -0.49 || fxGrid > cols - 1 + 0.49 || fyGrid < -0.49 || fyGrid > rows - 1 + 0.49) continue;

            const c0 = Math.floor(fxGrid), r0 = Math.floor(fyGrid);
            const c1 = c0 + 1, r1 = r0 + 1;
            let zObs = 0, nxObs = 0, nyObs = 0, nzObs = 0, rObs = 0, gObs = 0, bObs = 0;
            let usedBilinear = false;

            if (c0 >= 0 && r0 >= 0 && c1 < cols && r1 < rows) {
              const tx = fxGrid - c0, ty = fyGrid - r0;
              const i00 = r0 * cols + c0, i10 = i00 + 1, i01 = i00 + cols, i11 = i01 + 1;
              if (input.validMask[i00] && input.validMask[i10] && input.validMask[i01] && input.validMask[i11]) {
                const z00 = input.depths[i00], z10 = input.depths[i10], z01 = input.depths[i01], z11 = input.depths[i11];
                if (z00 >= 0.40 && z00 <= 5.2 && z10 >= 0.40 && z10 <= 5.2 &&
                    z01 >= 0.40 && z01 <= 5.2 && z11 >= 0.40 && z11 <= 5.2) {
                  const minZ4 = Math.min(z00, z10, z01, z11);
                  const maxZ4 = Math.max(z00, z10, z01, z11);
                  if (maxZ4 - minZ4 <= 0.14 * minZ4) {
                    const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
                    zObs = z00 * w00 + z10 * w10 + z01 * w01 + z11 * w11;
                    nxObs = kf.worldNormals[i00 * 3] * w00 + kf.worldNormals[i10 * 3] * w10 + kf.worldNormals[i01 * 3] * w01 + kf.worldNormals[i11 * 3] * w11;
                    nyObs = kf.worldNormals[i00 * 3 + 1] * w00 + kf.worldNormals[i10 * 3 + 1] * w10 + kf.worldNormals[i01 * 3 + 1] * w01 + kf.worldNormals[i11 * 3 + 1] * w11;
                    nzObs = kf.worldNormals[i00 * 3 + 2] * w00 + kf.worldNormals[i10 * 3 + 2] * w10 + kf.worldNormals[i01 * 3 + 2] * w01 + kf.worldNormals[i11 * 3 + 2] * w11;
                    rObs = kf.rgbGrid[i00 * 3] * w00 + kf.rgbGrid[i10 * 3] * w10 + kf.rgbGrid[i01 * 3] * w01 + kf.rgbGrid[i11 * 3] * w11;
                    gObs = kf.rgbGrid[i00 * 3 + 1] * w00 + kf.rgbGrid[i10 * 3 + 1] * w10 + kf.rgbGrid[i01 * 3 + 1] * w01 + kf.rgbGrid[i11 * 3 + 1] * w11;
                    bObs = kf.rgbGrid[i00 * 3 + 2] * w00 + kf.rgbGrid[i10 * 3 + 2] * w10 + kf.rgbGrid[i01 * 3 + 2] * w01 + kf.rgbGrid[i11 * 3 + 2] * w11;
                    usedBilinear = true;
                  }
                }
              }
            }

            if (!usedBilinear) {
              const nc = clamp(Math.round(fxGrid), 0, cols - 1);
              const nr = clamp(Math.round(fyGrid), 0, rows - 1);
              const nIdx = nr * cols + nc;
              const nz = input.depths[nIdx];
              if (!input.validMask[nIdx] || nz < 0.40 || nz > 5.2) continue;
              zObs = nz;
              nxObs = kf.worldNormals[nIdx * 3];
              nyObs = kf.worldNormals[nIdx * 3 + 1];
              nzObs = kf.worldNormals[nIdx * 3 + 2];
              rObs = kf.rgbGrid[nIdx * 3];
              gObs = kf.rgbGrid[nIdx * 3 + 1];
              bObs = kf.rgbGrid[nIdx * 3 + 2];
            }

            const sdf = zObs - zCam;
            if (sdf < -TRUNC_NEG || sdf > TRUNC_POS) continue;
            const nLen = Math.hypot(nxObs, nyObs, nzObs);
            if (nLen <= 1e-4) continue;
            nxObs /= nLen; nyObs /= nLen; nzObs /= nLen;

            const tcx = camX - vxPos, tcy = camY - vyPos, tcz = camZ - vzPos;
            const tcLen = Math.hypot(tcx, tcy, tcz);
            if (tcLen <= 1e-4) continue;
            const cosView = (nxObs * tcx + nyObs * tcy + nzObs * tcz) / tcLen;
            if (cosView < 0.08) continue;

            const mxDist = Math.abs((mx - centerMX) / halfMX);
            const myDist = Math.abs((my - centerMY) / halfMY);
            const centerBoost = Math.max(0.55, 1.0 - 0.35 * Math.max(mxDist, myDist));
            const viewBoost = 0.35 + 0.65 * cosView * cosView;
            const rawBaseW = clamp((viewBoost * centerBoost) / (0.65 + 0.22 * zCam) / calFactor, 0.35, 1.6);
            const baseW = Math.max(0.25, rawBaseW * weightScale);

            const vIdx = (lz << 6) | (ly << 3) | lx;
            const tsdfVal = sdf >= 0.0 ? Math.min(1.0, sdf / TRUNC_POS) : Math.max(-1.0, sdf / TRUNC_NEG);
            const oldW = block.weight[vIdx];
            const oldT = block.tsdf[vIdx];
            let effW = baseW;
            if (oldW >= 2.8) {
              const diff = Math.abs(tsdfVal - oldT);
              if (diff > 0.55) {
                effW *= clamp(0.55 / (diff * diff * 2.0), 0.18, 1.0);
              }
            }
            const newW = oldW + effW;
            block.tsdf[vIdx] = (oldT * oldW + tsdfVal * effW) / newW;
            block.weight[vIdx] = Math.min(120.0, newW);

            if (Math.abs(sdf) <= TRUNC_POS * 0.65) {
              block.colorR[vIdx] += rObs * effW;
              block.colorG[vIdx] += gObs * effW;
              block.colorB[vIdx] += bObs * effW;
              block.colorWeight[vIdx] += effW;
            }
          }
        }
      }
    }
  }

  // Step C1: Floor + color-gated Wall planar stabilization
  const wallRSamples = walls.map(() => []);
  const wallGSamples = walls.map(() => []);
  const wallBSamples = walls.map(() => []);
  if (walls.length > 0) {
    for (const [, block, bx, by, bz] of blockEntries) {
      const baseGX = bx * BLOCK_DIM, baseGY = by * BLOCK_DIM, baseGZ = bz * BLOCK_DIM;
      for (let lz = 0; lz < 8; lz++) {
        const vzPos = (baseGZ + lz + 0.5) * vs;
        for (let ly = 0; ly < 8; ly++) {
          const vyPos = (baseGY + ly + 0.5) * vs;
          if (vyPos < floorY + 0.30 || vyPos > ceilingY - 0.10) continue;
          for (let lx = 0; lx < 8; lx++) {
            const vIdx = (lz << 6) | (ly << 3) | lx;
            if (block.weight[vIdx] < 0.25) continue;
            const cw = block.colorWeight[vIdx];
            if (cw <= 1e-4) continue;
            const vxPos = (baseGX + lx + 0.5) * vs;
            let bestWall = -1, bestAbsDist = 0.14;
            for (let wIdx = 0; wIdx < walls.length; wIdx++) {
              const wall = walls[wIdx];
              const rx = vxPos - wall.ax, rz = vzPos - wall.az;
              const proj = rx * wall.dirX + rz * wall.dirZ;
              if (proj < -0.08 || proj > wall.len + 0.08) continue;
              const absD = Math.abs(rx * wall.inX + rz * wall.inZ);
              if (absD <= bestAbsDist) {
                bestAbsDist = absD;
                bestWall = wIdx;
              }
            }
            if (bestWall >= 0) {
              wallRSamples[bestWall].push(block.colorR[vIdx] / cw);
              wallGSamples[bestWall].push(block.colorG[vIdx] / cw);
              wallBSamples[bestWall].push(block.colorB[vIdx] / cw);
            }
          }
        }
      }
    }
  }

  const wallBaseRGB = walls.map(() => [0.88, 0.86, 0.83]);
  const hasWallColor = walls.map(() => false);
  for (let w = 0; w < walls.length; w++) {
    if (wallRSamples[w].length >= 12) {
      wallRSamples[w].sort((a, b) => a - b);
      wallGSamples[w].sort((a, b) => a - b);
      wallBSamples[w].sort((a, b) => a - b);
      const mid = Math.floor(wallRSamples[w].length / 2);
      wallBaseRGB[w] = [wallRSamples[w][mid], wallGSamples[w][mid], wallBSamples[w][mid]];
      hasWallColor[w] = true;
    }
  }

  for (const [, block, bx, by, bz] of blockEntries) {
    const baseGX = bx * BLOCK_DIM, baseGY = by * BLOCK_DIM, baseGZ = bz * BLOCK_DIM;
    for (let lz = 0; lz < 8; lz++) {
      const gz = baseGZ + lz;
      const vzPos = (gz + 0.5) * vs;
      for (let ly = 0; ly < 8; ly++) {
        const gy = baseGY + ly;
        const vyPos = (gy + 0.5) * vs;
        const nearFloor = Math.abs(vyPos - floorY) <= 0.075;
        const inWallBand = vyPos >= floorY + 0.12 && vyPos <= ceilingY - 0.10;
        if (!nearFloor && !inWallBand) continue;
        for (let lx = 0; lx < 8; lx++) {
          const gx = baseGX + lx;
          const vIdx = (lz << 6) | (ly << 3) | lx;
          if (block.weight[vIdx] < 0.25) continue;

          if (nearFloor) {
            const up = sampleVoxel(gx, gy + 1, gz);
            const down = sampleVoxel(gx, gy - 1, gz);
            if (up && down && up.weight >= 0.25 && down.weight >= 0.25 && (up.tsdf - down.tsdf) > 0.12) {
              const targetTsdf = clamp((vyPos - floorY) / TRUNC_POS, -1.0, 1.0);
              block.tsdf[vIdx] = block.tsdf[vIdx] * 0.75 + targetTsdf * 0.25;
              continue;
            }
          }

          if (inWallBand && walls.length > 0) {
            const vxPos = (gx + 0.5) * vs;
            let bestWall = -1, bestSignedDist = 0, bestAbsDist = 0.085;
            for (let wIdx = 0; wIdx < walls.length; wIdx++) {
              const wall = walls[wIdx];
              const rx = vxPos - wall.ax, rz = vzPos - wall.az;
              const proj = rx * wall.dirX + rz * wall.dirZ;
              if (proj < -0.08 || proj > wall.len + 0.08) continue;
              const signedD = rx * wall.inX + rz * wall.inZ;
              const absD = Math.abs(signedD);
              if (absD <= bestAbsDist) {
                bestAbsDist = absD;
                bestSignedDist = signedD;
                bestWall = wIdx;
              }
            }
            if (bestWall < 0 || !hasWallColor[bestWall]) continue;
            const cw = block.colorWeight[vIdx];
            if (cw <= 1e-4) continue;
            const vr = block.colorR[vIdx] / cw, vg = block.colorG[vIdx] / cw, vb = block.colorB[vIdx] / cw;
            const [br, bg, bb] = wallBaseRGB[bestWall];
            const vSum = Math.max(0.05, vr + vg + vb);
            const bSum = Math.max(0.05, br + bg + bb);
            const chromaDist = Math.hypot(vr / vSum - br / bSum, vg / vSum - bg / bSum, vb / vSum - bb / bSum);
            if (chromaDist > 0.16) continue;

            const px = sampleVoxel(gx + 1, gy, gz);
            const nx = sampleVoxel(gx - 1, gy, gz);
            const pz = sampleVoxel(gx, gy, gz + 1);
            const nz = sampleVoxel(gx, gy, gz - 1);
            if (!px || px.weight < 0.25 || !nx || nx.weight < 0.25 || !pz || pz.weight < 0.25 || !nz || nz.weight < 0.25) continue;
            const gx2 = px.tsdf - nx.tsdf, gz2 = pz.tsdf - nz.tsdf;
            const gLen = Math.hypot(gx2, gz2);
            if (gLen <= 0.08) continue;
            if ((gx2 / gLen) * walls[bestWall].inX + (gz2 / gLen) * walls[bestWall].inZ <= 0.80) continue;
            const targetTsdf = clamp(bestSignedDist / TRUNC_POS, -1.0, 1.0);
            block.tsdf[vIdx] = block.tsdf[vIdx] * 0.76 + targetTsdf * 0.24;
          }
        }
      }
    }
  }

  // Step C2a: 2-pass allocation of missing 6-neighbor boundary blocks before closing
  for (let c2aPass = 0; c2aPass < 2; c2aPass++) {
    const c2aEntries = Array.from(blocks.entries()).map(([k, b]) => [k, b, ...blockCoords.get(k)]);
    for (const [, block, bx, by, bz] of c2aEntries) {
      if (blocks.size >= MAX_BLOCKS) break;
      const baseGX = bx * BLOCK_DIM, baseGY = by * BLOCK_DIM, baseGZ = bz * BLOCK_DIM;
      for (let lz = 0; lz < 8; lz++) {
        const vzPos = (baseGZ + lz + 0.5) * vs;
        if (vzPos < minPolyZ - 0.5 || vzPos > maxPolyZ + 0.5) continue;
        for (let ly = 0; ly < 8; ly++) {
          const vyPos = (baseGY + ly + 0.5) * vs;
          if (vyPos < floorY - 0.12 || vyPos > ceilingY + 0.65) continue;
          for (let lx = 0; lx < 8; lx++) {
            if (blocks.size >= MAX_BLOCKS) break;
            const vxPos = (baseGX + lx + 0.5) * vs;
            if (vxPos < minPolyX - 0.5 || vxPos > maxPolyX + 0.5) continue;
            const vIdx = (lz << 6) | (ly << 3) | lx;
            if (block.weight[vIdx] < 0.25) continue;
            if (lx === 0) allocBlock(bx - 1, by, bz); else if (lx === 7) allocBlock(bx + 1, by, bz);
            if (ly === 0) allocBlock(bx, by - 1, bz); else if (ly === 7) allocBlock(bx, by + 1, bz);
            if (lz === 0) allocBlock(bx, by, bz - 1); else if (lz === 7) allocBlock(bx, by, bz + 1);
          }
        }
      }
    }
  }
  let activeEntries = Array.from(blocks.entries()).map(([k, b]) => [k, b, ...blockCoords.get(k)]);

  // Step C2b: 7-pass 18-neighborhood isotropic 3D morphological closing
  // The same sample written into `out` (no object per sample: the closing below reads millions). False if empty.
  function sampleInto18(out, nbBlocks, lx, ly, lz, ox, oy, oz) {
    let rx = lx + ox, bxOff = 1;
    if (rx < 0) { rx += 8; bxOff = 0; } else if (rx >= 8) { rx -= 8; bxOff = 2; }
    let ry = ly + oy, byOff = 1;
    if (ry < 0) { ry += 8; byOff = 0; } else if (ry >= 8) { ry -= 8; byOff = 2; }
    let rz = lz + oz, bzOff = 1;
    if (rz < 0) { rz += 8; bzOff = 0; } else if (rz >= 8) { rz -= 8; bzOff = 2; }
    const b = nbBlocks[bzOff * 9 + byOff * 3 + bxOff];
    if (!b) return false;
    const idx = (rz << 6) | (ry << 3) | rx;
    const w = b.weight[idx];
    if (w <= 0) return false;
    const cw = b.colorWeight[idx];
    out.r = cw > 1e-4 ? b.colorR[idx] / cw : 0.78;
    out.g = cw > 1e-4 ? b.colorG[idx] / cw : 0.76;
    out.b = cw > 1e-4 ? b.colorB[idx] / cw : 0.72;
    out.tsdf = b.tsdf[idx];
    out.weight = w;
    return true;
  }
  // Only the weight and level of that sample: most empty voxels are turned down on these alone, before any colour
  function weightInto18(out, nbBlocks, lx, ly, lz, ox, oy, oz) {
    let rx = lx + ox, bxOff = 1;
    if (rx < 0) { rx += 8; bxOff = 0; } else if (rx >= 8) { rx -= 8; bxOff = 2; }
    let ry = ly + oy, byOff = 1;
    if (ry < 0) { ry += 8; byOff = 0; } else if (ry >= 8) { ry -= 8; byOff = 2; }
    let rz = lz + oz, bzOff = 1;
    if (rz < 0) { rz += 8; bzOff = 0; } else if (rz >= 8) { rz -= 8; bzOff = 2; }
    const b = nbBlocks[bzOff * 9 + byOff * 3 + bxOff];
    if (!b) return false;
    const idx = (rz << 6) | (ry << 3) | rx;
    const w = b.weight[idx];
    if (w <= 0) return false;
    out.tsdf = b.tsdf[idx];
    out.weight = w;
    return true;
  }
  const scratchA = { tsdf: 0, weight: 0, r: 0, g: 0, b: 0 };
  const scratchB = { tsdf: 0, weight: 0, r: 0, g: 0, b: 0 };

  const pairs18 = [
    [[1, 0, 0], [-1, 0, 0], 1.0],
    [[0, 1, 0], [0, -1, 0], 1.0],
    [[0, 0, 1], [0, 0, -1], 1.0],
    [[1, 1, 0], [-1, -1, 0], 0.707],
    [[1, -1, 0], [-1, 1, 0], 0.707],
    [[1, 0, 1], [-1, 0, -1], 0.707],
    [[1, 0, -1], [-1, 0, 1], 0.707],
    [[0, 1, 1], [0, -1, -1], 0.707],
    [[0, 1, -1], [0, -1, 1], 0.707]
  ];

  for (let pass = 0; pass < 7; pass++) {
    const minNeighbors = pass === 0 ? 4 : 3;
    const patches = [];
    for (const [, block, bx, by, bz] of activeEntries) {
      const nbBlocks = new Array(27).fill(null);
      let anyPop = false;
      for (let bzo = -1; bzo <= 1; bzo++) {
        for (let byo = -1; byo <= 1; byo++) {
          for (let bxo = -1; bxo <= 1; bxo++) {
            const nb = blocks.get(blockKeyInt(bx + bxo, by + byo, bz + bzo));
            if (nb) {
              nbBlocks[(bzo + 1) * 9 + (byo + 1) * 3 + (bxo + 1)] = nb;
              anyPop = true;
            }
          }
        }
      }
      if (!anyPop) continue;
      for (let lz = 0; lz < 8; lz++) {
        for (let ly = 0; ly < 8; ly++) {
          for (let lx = 0; lx < 8; lx++) {
            const vIdx = (lz << 6) | (ly << 3) | lx;
            if (block.weight[vIdx] !== 0) continue;
            let nbCount = 0;
            let hasConsistentOpp = false;
            // first whether it gets filled at all (weights and levels only), then its value (same sums as always)
            for (let pi = 0; pi < pairs18.length; pi++) {
              const [posOff, negOff] = pairs18[pi];
              const sA = scratchA, sB = scratchB;
              const okA = weightInto18(sA, nbBlocks, lx, ly, lz, posOff[0], posOff[1], posOff[2]) && sA.weight >= 0.22;
              const okB = weightInto18(sB, nbBlocks, lx, ly, lz, negOff[0], negOff[1], negOff[2]) && sB.weight >= 0.22;
              if (okA) nbCount++;
              if (okB) nbCount++;
              if (okA && okB && Math.abs(sA.tsdf - sB.tsdf) <= 0.75) hasConsistentOpp = true;
            }
            if (nbCount < minNeighbors || !hasConsistentOpp) continue;
            nbCount = 0;
            hasConsistentOpp = false;
            let sumT = 0, sumR = 0, sumG = 0, sumB = 0, sumW = 0;
            for (let pi = 0; pi < pairs18.length; pi++) {
              const [posOff, negOff, distW] = pairs18[pi];
              const sA = scratchA, sB = scratchB;
              const okA = sampleInto18(sA, nbBlocks, lx, ly, lz, posOff[0], posOff[1], posOff[2]) && sA.weight >= 0.22;
              const okB = sampleInto18(sB, nbBlocks, lx, ly, lz, negOff[0], negOff[1], negOff[2]) && sB.weight >= 0.22;
              if (okA) {
                nbCount++;
                const effW = sA.weight * distW;
                sumT += sA.tsdf * effW;
                sumR += sA.r * effW; sumG += sA.g * effW; sumB += sA.b * effW;
                sumW += effW;
              }
              if (okB) {
                nbCount++;
                const effW = sB.weight * distW;
                sumT += sB.tsdf * effW;
                sumR += sB.r * effW; sumG += sB.g * effW; sumB += sB.b * effW;
                sumW += effW;
              }
              if (okA && okB && Math.abs(sA.tsdf - sB.tsdf) <= 0.75) {
                hasConsistentOpp = true;
              }
            }
            if (nbCount >= minNeighbors && hasConsistentOpp && sumW > 0) {
              patches.push([block, vIdx, sumT / sumW, sumR / sumW, sumG / sumW, sumB / sumW, 0.32]);
            }
          }
        }
      }
    }
    for (const [blk, vIdx, ts, rr, gg, bb, w] of patches) {
      blk.tsdf[vIdx] = ts;
      blk.weight[vIdx] = w;
      blk.colorR[vIdx] = rr * w;
      blk.colorG[vIdx] = gg * w;
      blk.colorB[vIdx] = bb * w;
      blk.colorWeight[vIdx] = w;
    }
  }

  // Step C2d: Block-allocated interior observed-floor X+Z span fill for large missed floor gaps
  {
    const rowSpan = new Map();
    const colSpan = new Map();
    const obsFloorCols = new Map();
    const gyMinFloor = Math.floor((floorY - 0.065) * invVs);
    const gyMaxFloor = Math.floor((floorY + 0.065) * invVs);

    for (const [, block, bx, by, bz] of activeEntries) {
      const baseGX = bx * BLOCK_DIM, baseGY = by * BLOCK_DIM, baseGZ = bz * BLOCK_DIM;
      for (let lz = 0; lz < 8; lz++) {
        const gz = baseGZ + lz;
        for (let ly = 0; ly < 8; ly++) {
          const gy = baseGY + ly;
          const vyPos = (gy + 0.5) * vs;
          if (Math.abs(vyPos - floorY) > 0.08) continue;
          for (let lx = 0; lx < 8; lx++) {
            const gx = baseGX + lx;
            const vIdx = (lz << 6) | (ly << 3) | lx;
            if (block.weight[vIdx] < 0.25) continue;
            const cw = block.colorWeight[vIdx];
            const rgb = cw > 1e-4
              ? [block.colorR[vIdx] / cw, block.colorG[vIdx] / cw, block.colorB[vIdx] / cw]
              : [0.76, 0.72, 0.64];
            const colKey = `${gx},${gz}`;
            const curMask = obsFloorCols.get(colKey) || 0;
            obsFloorCols.set(colKey, curMask | (vyPos < floorY ? 1 : 2));

            let rs = rowSpan.get(gz);
            if (!rs) {
              rowSpan.set(gz, { minX: gx, maxX: gx, minRgb: rgb, maxRgb: rgb });
            } else {
              if (gx < rs.minX) { rs.minX = gx; rs.minRgb = rgb; }
              if (gx > rs.maxX) { rs.maxX = gx; rs.maxRgb = rgb; }
            }
            let cs = colSpan.get(gx);
            if (!cs) {
              colSpan.set(gx, { minZ: gz, maxZ: gz, minRgb: rgb, maxRgb: rgb });
            } else {
              if (gz < cs.minZ) { cs.minZ = gz; cs.minRgb = rgb; }
              if (gz > cs.maxZ) { cs.maxZ = gz; cs.maxRgb = rgb; }
            }
          }
        }
      }
    }

    let spanAdded = false;
    for (const [gz, rs] of rowSpan.entries()) {
      if (blocks.size >= MAX_BLOCKS) break;
      const vzPos = (gz + 0.5) * vs;
      for (let gx = rs.minX + 1; gx < rs.maxX; gx++) {
        if (blocks.size >= MAX_BLOCKS) break;
        const cs = colSpan.get(gx);
        if (!cs || gz <= cs.minZ || gz >= cs.maxZ) continue;
        if (obsFloorCols.get(`${gx},${gz}`) === 3) continue;
        const vxPos = (gx + 0.5) * vs;
        if (!pointInsidePolygon2D(vxPos, vzPos, polygon)) continue;

        const wL = 1.0 / Math.max(1, gx - rs.minX);
        const wR = 1.0 / Math.max(1, rs.maxX - gx);
        const wD = 1.0 / Math.max(1, gz - cs.minZ);
        const wU = 1.0 / Math.max(1, cs.maxZ - gz);
        const wSum = wL + wR + wD + wU;
        const rr = (rs.minRgb[0] * wL + rs.maxRgb[0] * wR + cs.minRgb[0] * wD + cs.maxRgb[0] * wU) / wSum;
        const gg = (rs.minRgb[1] * wL + rs.maxRgb[1] * wR + cs.minRgb[1] * wD + cs.maxRgb[1] * wU) / wSum;
        const bb = (rs.minRgb[2] * wL + rs.maxRgb[2] * wR + cs.minRgb[2] * wD + cs.maxRgb[2] * wU) / wSum;

        for (let gy = gyMinFloor; gy <= gyMaxFloor; gy++) {
          if (blocks.size >= MAX_BLOCKS) break;
          const bx = gx >> 3, by = gy >> 3, bz = gz >> 3;
          allocBlock(bx, by, bz);
          const lx = gx & 7, ly = gy & 7, lz = gz & 7;
          if (lx === 0) allocBlock(bx - 1, by, bz); else if (lx === 7) allocBlock(bx + 1, by, bz);
          if (ly === 0) allocBlock(bx, by - 1, bz); else if (ly === 7) allocBlock(bx, by + 1, bz);
          if (lz === 0) allocBlock(bx, by, bz - 1); else if (lz === 7) allocBlock(bx, by, bz + 1);
          const blk = blocks.get(blockKeyInt(bx, by, bz));
          if (!blk) continue;
          const vIdx = (lz << 6) | (ly << 3) | lx;
          if (blk.weight[vIdx] >= 0.22) continue;
          const vyPos = (gy + 0.5) * vs;
          const ts = clamp((vyPos - floorY) / TRUNC_POS, -1.0, 1.0);
          blk.tsdf[vIdx] = ts;
          blk.weight[vIdx] = 0.30;
          blk.colorR[vIdx] = rr * 0.30;
          blk.colorG[vIdx] = gg * 0.30;
          blk.colorB[vIdx] = bb * 0.30;
          blk.colorWeight[vIdx] = 0.30;
          spanAdded = true;
        }
      }
    }
    if (spanAdded) {
      activeEntries = Array.from(blocks.entries()).map(([k, b]) => [k, b, ...blockCoords.get(k)]);
    }
  }

  // Step C2c: Local planar floor (5 passes, 6-voxel) and ceiling/wall (3 passes, 4-voxel) gap fill
  const floorOffsets4 = [
    [1, 0], [-1, 0], [0, 1], [0, -1],
    [2, 0], [-2, 0], [0, 2], [0, -2],
    [3, 0], [-3, 0], [0, 3], [0, -3],
    [4, 0], [-4, 0], [0, 4], [0, -4]
  ];
  const floorOffsets6 = [
    ...floorOffsets4,
    [5, 0], [-5, 0], [0, 5], [0, -5],
    [6, 0], [-6, 0], [0, 6], [0, -6]
  ];
  for (let pass = 0; pass < 5; pass++) {
    const patches = [];
    for (const [, block, bx, by, bz] of activeEntries) {
      const baseGX = bx * BLOCK_DIM, baseGY = by * BLOCK_DIM, baseGZ = bz * BLOCK_DIM;
      for (let lz = 0; lz < 8; lz++) {
        const gz = baseGZ + lz;
        const vzPos = (gz + 0.5) * vs;
        for (let ly = 0; ly < 8; ly++) {
          const gy = baseGY + ly;
          const vyPos = (gy + 0.5) * vs;
          const onFloor = Math.abs(vyPos - floorY) <= 0.055;
          const onCeiling = pass < 3 && Math.abs(vyPos - ceilingY) <= 0.075;
          const onWallBand = pass < 3 && vyPos >= floorY + 0.08 && vyPos <= ceilingY - 0.08;
          if (!onFloor && !onCeiling && !onWallBand) continue;
          for (let lx = 0; lx < 8; lx++) {
            const gx = baseGX + lx;
            const vIdx = (lz << 6) | (ly << 3) | lx;
            if (block.weight[vIdx] !== 0) continue;
            const vxPos = (gx + 0.5) * vs;
            if ((onFloor || onCeiling) && pointInsidePolygon2D(vxPos, vzPos, polygon)) {
              const offsets = onFloor ? floorOffsets6 : floorOffsets4;
              let hasPosX = false, hasNegX = false, hasPosZ = false, hasNegZ = false;
              let sumR = 0, sumG = 0, sumB = 0, sumW = 0, hitCount = 0;
              for (const [ox, oz] of offsets) {
                const s = sampleVoxel(gx + ox, gy, gz + oz);
                if (s && s.weight >= 0.25) {
                  if (ox > 0) hasPosX = true; if (ox < 0) hasNegX = true;
                  if (oz > 0) hasPosZ = true; if (oz < 0) hasNegZ = true;
                  sumR += s.rgb[0] * s.weight; sumG += s.rgb[1] * s.weight; sumB += s.rgb[2] * s.weight;
                  sumW += s.weight; hitCount++;
                }
              }
              const opp = (hasPosX && hasNegX) || (hasPosZ && hasNegZ);
              if ((hitCount >= 3 || (hitCount >= 2 && opp)) && opp && sumW > 0) {
                const targetRaw = onFloor ? (vyPos - floorY) : (ceilingY - vyPos);
                patches.push([block, vIdx, clamp(targetRaw / TRUNC_POS, -1.0, 1.0), sumR / sumW, sumG / sumW, sumB / sumW, 0.28]);
              }
              continue;
            }
            if (onWallBand && walls.length > 0) {
              let bestWall = -1, bestSignedDist = 0, bestAbsDist = 0.055;
              for (let wIdx = 0; wIdx < walls.length; wIdx++) {
                const wall = walls[wIdx];
                const rx = vxPos - wall.ax, rz = vzPos - wall.az;
                const proj = rx * wall.dirX + rz * wall.dirZ;
                if (proj < -0.05 || proj > wall.len + 0.05) continue;
                const signedD = rx * wall.inX + rz * wall.inZ;
                const absD = Math.abs(signedD);
                if (absD <= bestAbsDist) {
                  bestAbsDist = absD; bestSignedDist = signedD; bestWall = wIdx;
                }
              }
              if (bestWall < 0) continue;
              const wall = walls[bestWall];
              const dx1 = Math.round(wall.dirX), dz1 = Math.round(wall.dirZ);
              const dx2 = Math.round(wall.dirX * 2), dz2 = Math.round(wall.dirZ * 2);
              const dx3 = Math.round(wall.dirX * 3), dz3 = Math.round(wall.dirZ * 3);
              const dx4 = Math.round(wall.dirX * 4), dz4 = Math.round(wall.dirZ * 4);
              const wOffsets = [
                [dx1, 0, dz1, 1], [-dx1, 0, -dz1, 2], [0, 1, 0, 3], [0, -1, 0, 4],
                [dx2, 0, dz2, 1], [-dx2, 0, -dz2, 2], [0, 2, 0, 3], [0, -2, 0, 4],
                [dx3, 0, dz3, 1], [-dx3, 0, -dz3, 2], [0, 3, 0, 3], [0, -3, 0, 4],
                [dx4, 0, dz4, 1], [-dx4, 0, -dz4, 2], [0, 4, 0, 3], [0, -4, 0, 4]
              ];
              let hasPosU = false, hasNegU = false, hasPosY = false, hasNegY = false;
              let sumR = 0, sumG = 0, sumB = 0, sumW = 0, hitCount = 0;
              for (const [ox, oy, oz, tag] of wOffsets) {
                if (ox === 0 && oy === 0 && oz === 0) continue;
                const s = sampleVoxel(gx + ox, gy + oy, gz + oz);
                if (s && s.weight >= 0.25) {
                  if (tag === 1) hasPosU = true; else if (tag === 2) hasNegU = true;
                  else if (tag === 3) hasPosY = true; else if (tag === 4) hasNegY = true;
                  sumR += s.rgb[0] * s.weight; sumG += s.rgb[1] * s.weight; sumB += s.rgb[2] * s.weight;
                  sumW += s.weight; hitCount++;
                }
              }
              const opp = (hasPosU && hasNegU) || (hasPosY && hasNegY);
              if ((hitCount >= 3 || (hitCount >= 2 && opp)) && opp && sumW > 0) {
                patches.push([block, vIdx, clamp(bestSignedDist / TRUNC_POS, -1.0, 1.0), sumR / sumW, sumG / sumW, sumB / sumW, 0.28]);
              }
            }
          }
        }
      }
    }
    for (const [blk, vIdx, ts, rr, gg, bb, w] of patches) {
      blk.tsdf[vIdx] = ts;
      blk.weight[vIdx] = w;
      blk.colorR[vIdx] = rr * w;
      blk.colorG[vIdx] = gg * w;
      blk.colorB[vIdx] = bb * w;
      blk.colorWeight[vIdx] = w;
    }
  }

  // Step C2d: Block-allocated interior observed-floor X+Z span fill for large missed floor gaps
  {
    const rowSpan = new Map();
    const colSpan = new Map();
    const obsFloorCols = new Map();
    const gyMinFloor = Math.floor((floorY - 0.065) * invVs);
    const gyMaxFloor = Math.floor((floorY + 0.065) * invVs);

    for (const [, block, bx, by, bz] of activeEntries) {
      const baseGX = bx * BLOCK_DIM, baseGY = by * BLOCK_DIM, baseGZ = bz * BLOCK_DIM;
      for (let lz = 0; lz < 8; lz++) {
        const gz = baseGZ + lz;
        for (let ly = 0; ly < 8; ly++) {
          const gy = baseGY + ly;
          const vyPos = (gy + 0.5) * vs;
          if (Math.abs(vyPos - floorY) > 0.08) continue;
          for (let lx = 0; lx < 8; lx++) {
            const gx = baseGX + lx;
            const vIdx = (lz << 6) | (ly << 3) | lx;
            if (block.weight[vIdx] < 0.25) continue;
            const cw = block.colorWeight[vIdx];
            const rgb = cw > 1e-4
              ? [block.colorR[vIdx] / cw, block.colorG[vIdx] / cw, block.colorB[vIdx] / cw]
              : [0.76, 0.72, 0.64];
            const colKey = `${gx},${gz}`;
            const curMask = obsFloorCols.get(colKey) || 0;
            obsFloorCols.set(colKey, curMask | (vyPos < floorY ? 1 : 2));

            let rs = rowSpan.get(gz);
            if (!rs) {
              rowSpan.set(gz, { minX: gx, maxX: gx, minRgb: rgb, maxRgb: rgb });
            } else {
              if (gx < rs.minX) { rs.minX = gx; rs.minRgb = rgb; }
              if (gx > rs.maxX) { rs.maxX = gx; rs.maxRgb = rgb; }
            }
            let cs = colSpan.get(gx);
            if (!cs) {
              colSpan.set(gx, { minZ: gz, maxZ: gz, minRgb: rgb, maxRgb: rgb });
            } else {
              if (gz < cs.minZ) { cs.minZ = gz; cs.minRgb = rgb; }
              if (gz > cs.maxZ) { cs.maxZ = gz; cs.maxRgb = rgb; }
            }
          }
        }
      }
    }

    let spanAdded = false;
    for (const [gz, rs] of rowSpan.entries()) {
      if (blocks.size >= MAX_BLOCKS) break;
      const vzPos = (gz + 0.5) * vs;
      for (let gx = rs.minX + 1; gx < rs.maxX; gx++) {
        if (blocks.size >= MAX_BLOCKS) break;
        const cs = colSpan.get(gx);
        if (!cs || gz <= cs.minZ || gz >= cs.maxZ) continue;
        if (obsFloorCols.get(`${gx},${gz}`) === 3) continue;
        const vxPos = (gx + 0.5) * vs;
        if (!pointInsidePolygon2D(vxPos, vzPos, polygon)) continue;

        const wL = 1.0 / Math.max(1, gx - rs.minX);
        const wR = 1.0 / Math.max(1, rs.maxX - gx);
        const wD = 1.0 / Math.max(1, gz - cs.minZ);
        const wU = 1.0 / Math.max(1, cs.maxZ - gz);
        const wSum = wL + wR + wD + wU;
        const rr = (rs.minRgb[0] * wL + rs.maxRgb[0] * wR + cs.minRgb[0] * wD + cs.maxRgb[0] * wU) / wSum;
        const gg = (rs.minRgb[1] * wL + rs.maxRgb[1] * wR + cs.minRgb[1] * wD + cs.maxRgb[1] * wU) / wSum;
        const bb = (rs.minRgb[2] * wL + rs.maxRgb[2] * wR + cs.minRgb[2] * wD + cs.maxRgb[2] * wU) / wSum;

        for (let gy = gyMinFloor; gy <= gyMaxFloor; gy++) {
          if (blocks.size >= MAX_BLOCKS) break;
          const bx = gx >> 3, by = gy >> 3, bz = gz >> 3;
          allocBlock(bx, by, bz);
          const lx = gx & 7, ly = gy & 7, lz = gz & 7;
          if (lx === 0) allocBlock(bx - 1, by, bz); else if (lx === 7) allocBlock(bx + 1, by, bz);
          if (ly === 0) allocBlock(bx, by - 1, bz); else if (ly === 7) allocBlock(bx, by + 1, bz);
          if (lz === 0) allocBlock(bx, by, bz - 1); else if (lz === 7) allocBlock(bx, by, bz + 1);
          const blk = blocks.get(blockKeyInt(bx, by, bz));
          if (!blk) continue;
          const vIdx = (lz << 6) | (ly << 3) | lx;
          if (blk.weight[vIdx] >= 0.22) continue;
          const vyPos = (gy + 0.5) * vs;
          const ts = clamp((vyPos - floorY) / TRUNC_POS, -1.0, 1.0);
          blk.tsdf[vIdx] = ts;
          blk.weight[vIdx] = 0.30;
          blk.colorR[vIdx] = rr * 0.30;
          blk.colorG[vIdx] = gg * 0.30;
          blk.colorB[vIdx] = bb * 0.30;
          blk.colorWeight[vIdx] = 0.30;
          spanAdded = true;
        }
      }
    }
    if (spanAdded) {
      activeEntries = Array.from(blocks.entries()).map(([k, b]) => [k, b, ...blockCoords.get(k)]);
    }
  }

  if (fineDetail) {
    const coarse = activeEntries.map(([, block, bx, by, bz]) => [block, bx, by, bz]);
    const refined = refineVolume(coarse, sampleVoxel, inputs, walls, polygon, floorY, ceilingY);
    blocks = new Map(Array.from(refined, ([key, [block]]) => [key, block]));
    lastAllocKey = NaN;
    activeEntries = Array.from(refined, ([key, entry]) => [key, ...entry]);
    vs = FINE_VOXEL_SIZE;
  }

  // Step D: Dual Surface Nets extraction
  const edgePairs = [
    [0, 1], [2, 3], [4, 5], [6, 7],
    [0, 2], [1, 3], [4, 6], [5, 7],
    [0, 4], [1, 5], [2, 6], [3, 7]
  ];
  let rawVerts = [];
  let rawColors = [];
  const cellToVert = new Map();

  for (const [, , bx, by, bz] of activeEntries) {
    const baseGX = bx * BLOCK_DIM, baseGY = by * BLOCK_DIM, baseGZ = bz * BLOCK_DIM;
    for (let lz = 0; lz < 8; lz++) {
      const gz = baseGZ + lz;
      for (let ly = 0; ly < 8; ly++) {
        const gy = baseGY + ly;
        for (let lx = 0; lx < 8; lx++) {
          const gx = baseGX + lx;
          const c0 = sampleVoxel(gx, gy, gz); if (!c0 || c0.weight < 0.18) continue;
          const c1 = sampleVoxel(gx + 1, gy, gz); if (!c1 || c1.weight < 0.18) continue;
          const c2 = sampleVoxel(gx, gy + 1, gz); if (!c2 || c2.weight < 0.18) continue;
          const c3 = sampleVoxel(gx + 1, gy + 1, gz); if (!c3 || c3.weight < 0.18) continue;
          const c4 = sampleVoxel(gx, gy, gz + 1); if (!c4 || c4.weight < 0.18) continue;
          const c5 = sampleVoxel(gx + 1, gy, gz + 1); if (!c5 || c5.weight < 0.18) continue;
          const c6 = sampleVoxel(gx, gy + 1, gz + 1); if (!c6 || c6.weight < 0.18) continue;
          const c7 = sampleVoxel(gx + 1, gy + 1, gz + 1); if (!c7 || c7.weight < 0.18) continue;

          const vals = [c0.tsdf, c1.tsdf, c2.tsdf, c3.tsdf, c4.tsdf, c5.tsdf, c6.tsdf, c7.tsdf];
          let hasNeg = false, hasPos = false;
          for (let vi = 0; vi < 8; vi++) {
            if (vals[vi] < 0) hasNeg = true; else hasPos = true;
          }
          if (!hasNeg || !hasPos) continue;

          const rgbs = [c0.rgb, c1.rgb, c2.rgb, c3.rgb, c4.rgb, c5.rgb, c6.rgb, c7.rgb];
          const corners = [
            [(gx + 0.5) * vs, (gy + 0.5) * vs, (gz + 0.5) * vs],
            [(gx + 1.5) * vs, (gy + 0.5) * vs, (gz + 0.5) * vs],
            [(gx + 0.5) * vs, (gy + 1.5) * vs, (gz + 0.5) * vs],
            [(gx + 1.5) * vs, (gy + 1.5) * vs, (gz + 0.5) * vs],
            [(gx + 0.5) * vs, (gy + 0.5) * vs, (gz + 1.5) * vs],
            [(gx + 1.5) * vs, (gy + 0.5) * vs, (gz + 1.5) * vs],
            [(gx + 0.5) * vs, (gy + 1.5) * vs, (gz + 1.5) * vs],
            [(gx + 1.5) * vs, (gy + 1.5) * vs, (gz + 1.5) * vs]
          ];
          let ax = 0, ay = 0, az = 0, ar = 0, ag = 0, ab = 0, crossCount = 0;
          for (const [ia, ib] of edgePairs) {
            const sA = vals[ia], sB = vals[ib];
            if ((sA < 0) !== (sB < 0)) {
              const denom = sA - sB;
              const t = Math.abs(denom) > 1e-6 ? clamp(sA / denom, 0.02, 0.98) : 0.5;
              const oma = 1.0 - t;
              ax += corners[ia][0] * oma + corners[ib][0] * t;
              ay += corners[ia][1] * oma + corners[ib][1] * t;
              az += corners[ia][2] * oma + corners[ib][2] * t;
              ar += rgbs[ia][0] * oma + rgbs[ib][0] * t;
              ag += rgbs[ia][1] * oma + rgbs[ib][1] * t;
              ab += rgbs[ia][2] * oma + rgbs[ib][2] * t;
              crossCount++;
            }
          }
          if (crossCount <= 0) continue;
          const vertIdx = rawVerts.length / 3;
          rawVerts.push(ax / crossCount, ay / crossCount, az / crossCount);
          rawColors.push(ar / crossCount, ag / crossCount, ab / crossCount);
          cellToVert.set(cellKeyStr(gx, gy, gz), vertIdx);
        }
      }
    }
  }

  if (rawVerts.length < 36) return null;
  let rawIndices = [];
  function emitQuad(a, b, c, d) {
    const ax = rawVerts[a * 3], ay = rawVerts[a * 3 + 1], az = rawVerts[a * 3 + 2];
    const bx = rawVerts[b * 3], by = rawVerts[b * 3 + 1], bz = rawVerts[b * 3 + 2];
    const cx = rawVerts[c * 3], cy = rawVerts[c * 3 + 1], cz = rawVerts[c * 3 + 2];
    const dx = rawVerts[d * 3], dy = rawVerts[d * 3 + 1], dz = rawVerts[d * 3 + 2];
    const dAC = (ax - cx) ** 2 + (ay - cy) ** 2 + (az - cz) ** 2;
    const dBD = (bx - dx) ** 2 + (by - dy) ** 2 + (bz - dz) ** 2;
    if (dAC <= dBD) {
      rawIndices.push(a, b, c, a, c, d);
    } else {
      rawIndices.push(a, b, d, b, c, d);
    }
  }

  for (const [, , bx, by, bz] of activeEntries) {
    const baseGX = bx * BLOCK_DIM, baseGY = by * BLOCK_DIM, baseGZ = bz * BLOCK_DIM;
    for (let lz = 0; lz < 8; lz++) {
      const gz = baseGZ + lz;
      for (let ly = 0; ly < 8; ly++) {
        const gy = baseGY + ly;
        for (let lx = 0; lx < 8; lx++) {
          const gx = baseGX + lx;
          const c0 = sampleVoxel(gx, gy, gz);
          if (!c0 || c0.weight < 0.18) continue;
          const s0 = c0.tsdf;

          const cx = sampleVoxel(gx + 1, gy, gz);
          if (cx && cx.weight >= 0.18 && ((s0 < 0) !== (cx.tsdf < 0))) {
            const v00 = cellToVert.get(cellKeyStr(gx, gy - 1, gz - 1));
            const v10 = cellToVert.get(cellKeyStr(gx, gy, gz - 1));
            const v11 = cellToVert.get(cellKeyStr(gx, gy, gz));
            const v01 = cellToVert.get(cellKeyStr(gx, gy - 1, gz));
            if (v00 !== undefined && v10 !== undefined && v11 !== undefined && v01 !== undefined) {
              if (s0 < 0) emitQuad(v00, v10, v11, v01); else emitQuad(v00, v01, v11, v10);
            }
          }
          const cy = sampleVoxel(gx, gy + 1, gz);
          if (cy && cy.weight >= 0.18 && ((s0 < 0) !== (cy.tsdf < 0))) {
            const v00 = cellToVert.get(cellKeyStr(gx - 1, gy, gz - 1));
            const v10 = cellToVert.get(cellKeyStr(gx, gy, gz - 1));
            const v11 = cellToVert.get(cellKeyStr(gx, gy, gz));
            const v01 = cellToVert.get(cellKeyStr(gx - 1, gy, gz));
            if (v00 !== undefined && v10 !== undefined && v11 !== undefined && v01 !== undefined) {
              if (s0 < 0) emitQuad(v00, v01, v11, v10); else emitQuad(v00, v10, v11, v01);
            }
          }
          const cz = sampleVoxel(gx, gy, gz + 1);
          if (cz && cz.weight >= 0.18 && ((s0 < 0) !== (cz.tsdf < 0))) {
            const v00 = cellToVert.get(cellKeyStr(gx - 1, gy - 1, gz));
            const v10 = cellToVert.get(cellKeyStr(gx, gy - 1, gz));
            const v11 = cellToVert.get(cellKeyStr(gx, gy, gz));
            const v01 = cellToVert.get(cellKeyStr(gx - 1, gy, gz));
            if (v00 !== undefined && v10 !== undefined && v11 !== undefined && v01 !== undefined) {
              if (s0 < 0) emitQuad(v00, v10, v11, v01); else emitQuad(v00, v01, v11, v10);
            }
          }
        }
      }
    }
  }

  if (fineDetail) {
    ({ vertices: rawVerts, colors: rawColors, indices: rawIndices } = mergeFlatCells(rawVerts, rawColors, rawIndices));
  }

  // Step E1: Clip exterior fragments > 0.24 m outside RoomPlan polygon unless several views agree on them,
  // then island pruning & compaction
  const outsideViews = countViewsOutsidePolygon(inputs, polygon, walls);
  const clippedIndices = [];
  for (let i = 0; i + 2 < rawIndices.length; i += 3) {
    const a = rawIndices[i], b = rawIndices[i + 1], c = rawIndices[i + 2];
    const mx = (rawVerts[a * 3] + rawVerts[b * 3] + rawVerts[c * 3]) / 3;
    const mz = (rawVerts[a * 3 + 2] + rawVerts[b * 3 + 2] + rawVerts[c * 3 + 2]) / 3;
    let keep = pointInsidePolygon2D(mx, mz, polygon);
    if (!keep) {
      const wallDist = minWallDistance2D(mx, mz, walls);
      if (wallDist <= OUTSIDE_CLIP_M) {
        keep = true;
      } else if (wallDist <= OUTSIDE_KEEP_M) {
        const my = (rawVerts[a * 3 + 1] + rawVerts[b * 3 + 1] + rawVerts[c * 3 + 1]) / 3;
        keep = (outsideViews.get(outsideCellKey(mx, my, mz))?.views ?? 0) >= OUTSIDE_KEEP_MIN_VIEWS;
      }
    }
    if (keep) clippedIndices.push(a, b, c);
  }
  const coarseTriangleArea = fineDetail ? VOXEL_SIZE * VOXEL_SIZE / 2 : 0;
  const cleanIndicesRaw = removeSmallIslands(clippedIndices, rawVerts, walls, floorY, ceilingY, 36, coarseTriangleArea);
  if (cleanIndicesRaw.length < 30) return null;

  const rawVertCount = rawVerts.length / 3;
  const remap = new Int32Array(rawVertCount).fill(-1);
  const verticesList = [];
  const colorsList = [];
  let indices = new Int32Array(cleanIndicesRaw.length);

  for (let i = 0; i < cleanIndicesRaw.length; i++) {
    const oldIdx = cleanIndicesRaw[i];
    let mapped = remap[oldIdx];
    if (mapped < 0) {
      mapped = verticesList.length / 3;
      remap[oldIdx] = mapped;
      verticesList.push(rawVerts[oldIdx * 3], rawVerts[oldIdx * 3 + 1], rawVerts[oldIdx * 3 + 2]);
      colorsList.push(rawColors[oldIdx * 3], rawColors[oldIdx * 3 + 1], rawColors[oldIdx * 3 + 2]);
    }
    indices[i] = mapped;
  }

  let vertices = new Float32Array(verticesList);
  let colors = new Float32Array(colorsList);
  const vCount = vertices.length / 3;
  const triCount = indices.length / 3;
  if (vCount < 3 || triCount < 10) return null;

  // Step E2: Feature-preserving bilateral mesh denoising + gentle Taubin pass + boundary tangential smoothing
  const edgeTriCount = new Map();
  const neighbors = Array.from({ length: vCount }, () => new Set());
  const vertToTris = Array.from({ length: vCount }, () => []);

  for (let t = 0; t < triCount; t++) {
    const base = t * 3;
    const a = indices[base], b = indices[base + 1], c = indices[base + 2];
    const e1 = edgeKeyBig(a, b), e2 = edgeKeyBig(b, c), e3 = edgeKeyBig(c, a);
    edgeTriCount.set(e1, (edgeTriCount.get(e1) || 0) + 1);
    edgeTriCount.set(e2, (edgeTriCount.get(e2) || 0) + 1);
    edgeTriCount.set(e3, (edgeTriCount.get(e3) || 0) + 1);
    neighbors[a].add(b); neighbors[a].add(c);
    neighbors[b].add(a); neighbors[b].add(c);
    neighbors[c].add(a); neighbors[c].add(b);
    vertToTris[a].push(t); vertToTris[b].push(t); vertToTris[c].push(t);
  }

  const isBoundary = new Uint8Array(vCount);
  const boundaryNeighbors = Array.from({ length: vCount }, () => []);
  for (const [ek, cnt] of edgeTriCount.entries()) {
    if (cnt === 1) {
      const a = ek % 4294967296;
      const b = Math.floor(ek / 4294967296);
      if (a < vCount && b < vCount) {
        isBoundary[a] = 1; isBoundary[b] = 1;
        boundaryNeighbors[a].push(b); boundaryNeighbors[b].push(a);
      }
    }
  }

  let triNormals = new Float32Array(triCount * 3);
  const triAreas = new Float32Array(triCount);
  const triCentroids = new Float32Array(triCount * 3);
  for (let t = 0; t < triCount; t++) {
    const base = t * 3;
    const i0 = indices[base] * 3, i1 = indices[base + 1] * 3, i2 = indices[base + 2] * 3;
    const p0x = vertices[i0], p0y = vertices[i0 + 1], p0z = vertices[i0 + 2];
    const p1x = vertices[i1], p1y = vertices[i1 + 1], p1z = vertices[i1 + 2];
    const p2x = vertices[i2], p2y = vertices[i2 + 1], p2z = vertices[i2 + 2];
    const ux = p1x - p0x, uy = p1y - p0y, uz = p1z - p0z;
    const vx = p2x - p0x, vy = p2y - p0y, vz = p2z - p0z;
    const rnx = uy * vz - uz * vy, rny = uz * vx - ux * vz, rnz = ux * vy - uy * vx;
    const len = Math.hypot(rnx, rny, rnz);
    if (len > 1e-6) {
      triNormals[t * 3] = rnx / len; triNormals[t * 3 + 1] = rny / len; triNormals[t * 3 + 2] = rnz / len;
    } else {
      triNormals[t * 3 + 1] = 1.0;
    }
    triAreas[t] = Math.max(1e-6, len * 0.5);
    triCentroids[t * 3] = (p0x + p1x + p2x) / 3;
    triCentroids[t * 3 + 1] = (p0y + p1y + p2y) / 3;
    triCentroids[t * 3 + 2] = (p0z + p1z + p2z) / 3;
  }

  // Finer triangles need more passes to smooth over the same distance
  const smoothingPasses = fineDetail ? 6 : 3;
  let filteredNormals = new Float32Array(triNormals);
  const sigmaN = 0.10;
  const invTwoSigmaSq = -0.5 / (sigmaN * sigmaN);
  for (let pass = 0; pass < smoothingPasses; pass++) {
    const nextNormals = new Float32Array(filteredNormals);
    for (let t = 0; t < triCount; t++) {
      const nxT = filteredNormals[t * 3], nyT = filteredNormals[t * 3 + 1], nzT = filteredNormals[t * 3 + 2];
      let ax = nxT * triAreas[t], ay = nyT * triAreas[t], az = nzT * triAreas[t];
      const base = t * 3;
      for (let k = 0; k < 3; k++) {
        const inc = vertToTris[indices[base + k]];
        for (let j = 0; j < inc.length; j++) {
          const nb = inc[j];
          if (nb === t) continue;
          const nbx = filteredNormals[nb * 3], nby = filteredNormals[nb * 3 + 1], nbz = filteredNormals[nb * 3 + 2];
          const d = clamp(nxT * nbx + nyT * nby + nzT * nbz, -1.0, 1.0);
          const diff = 1.0 - d;
          const w = triAreas[nb] * Math.exp(invTwoSigmaSq * diff * diff);
          ax += nbx * w; ay += nby * w; az += nbz * w;
        }
      }
      const accLen = Math.hypot(ax, ay, az);
      if (accLen > 1e-6) {
        nextNormals[t * 3] = ax / accLen; nextNormals[t * 3 + 1] = ay / accLen; nextNormals[t * 3 + 2] = az / accLen;
      }
    }
    filteredNormals = nextNormals;
  }

  for (let pass = 0; pass < smoothingPasses; pass++) {
    for (let t = 0; t < triCount; t++) {
      const base = t * 3;
      const i0 = indices[base] * 3, i1 = indices[base + 1] * 3, i2 = indices[base + 2] * 3;
      triCentroids[t * 3] = (vertices[i0] + vertices[i1] + vertices[i2]) / 3;
      triCentroids[t * 3 + 1] = (vertices[i0 + 1] + vertices[i1 + 1] + vertices[i2 + 1]) / 3;
      triCentroids[t * 3 + 2] = (vertices[i0 + 2] + vertices[i1 + 2] + vertices[i2 + 2]) / 3;
    }
    const nextVerts = new Float32Array(vertices);
    for (let v = 0; v < vCount; v++) {
      if (isBoundary[v]) continue;
      const inc = vertToTris[v];
      if (!inc.length) continue;
      let ax = 0, ay = 0, az = 0, wSum = 0;
      const pvx = vertices[v * 3], pvy = vertices[v * 3 + 1], pvz = vertices[v * 3 + 2];
      for (let j = 0; j < inc.length; j++) {
        const t = inc[j];
        const nx = filteredNormals[t * 3], ny = filteredNormals[t * 3 + 1], nz = filteredNormals[t * 3 + 2];
        const a = triAreas[t];
        const dotP = nx * (triCentroids[t * 3] - pvx) + ny * (triCentroids[t * 3 + 1] - pvy) + nz * (triCentroids[t * 3 + 2] - pvz);
        const s = dotP * a;
        ax += nx * s; ay += ny * s; az += nz * s; wSum += a;
      }
      if (wSum <= 1e-7) continue;
      let sx = (ax / wSum) * 0.70, sy = (ay / wSum) * 0.70, sz = (az / wSum) * 0.70;
      const sLen = Math.hypot(sx, sy, sz);
      if (sLen > 0.025) {
        const sc = 0.025 / sLen;
        sx *= sc; sy *= sc; sz *= sc;
      }
      nextVerts[v * 3] = pvx + sx; nextVerts[v * 3 + 1] = pvy + sy; nextVerts[v * 3 + 2] = pvz + sz;
    }
    vertices = nextVerts;
  }

  function taubinPass(factor) {
    const nextVerts = new Float32Array(vertices);
    for (let v = 0; v < vCount; v++) {
      if (isBoundary[v]) continue;
      const nbSet = neighbors[v];
      if (nbSet.size === 0) continue;
      let ax = 0, ay = 0, az = 0;
      for (const nb of nbSet) {
        ax += vertices[nb * 3]; ay += vertices[nb * 3 + 1]; az += vertices[nb * 3 + 2];
      }
      ax /= nbSet.size; ay /= nbSet.size; az /= nbSet.size;
      nextVerts[v * 3] = vertices[v * 3] + (ax - vertices[v * 3]) * factor;
      nextVerts[v * 3 + 1] = vertices[v * 3 + 1] + (ay - vertices[v * 3 + 1]) * factor;
      nextVerts[v * 3 + 2] = vertices[v * 3 + 2] + (az - vertices[v * 3 + 2]) * factor;
    }
    vertices = nextVerts;
  }
  taubinPass(0.25);
  taubinPass(-0.26);

  function computeUnitNormals() {
    const vc = Math.floor(vertices.length / 3);
    const tc = Math.floor(indices.length / 3);
    const nOut = new Float32Array(vc * 3);
    for (let t = 0; t < tc; t++) {
      const base = t * 3;
      const i0 = indices[base] * 3, i1 = indices[base + 1] * 3, i2 = indices[base + 2] * 3;
      const ux = vertices[i1] - vertices[i0], uy = vertices[i1 + 1] - vertices[i0 + 1], uz = vertices[i1 + 2] - vertices[i0 + 2];
      const vx = vertices[i2] - vertices[i0], vy = vertices[i2 + 1] - vertices[i0 + 1], vz = vertices[i2 + 2] - vertices[i0 + 2];
      const fnx = uy * vz - uz * vy, fny = uz * vx - ux * vz, fnz = ux * vy - uy * vx;
      nOut[i0] += fnx; nOut[i0 + 1] += fny; nOut[i0 + 2] += fnz;
      nOut[i1] += fnx; nOut[i1 + 1] += fny; nOut[i1 + 2] += fnz;
      nOut[i2] += fnx; nOut[i2 + 1] += fny; nOut[i2 + 2] += fnz;
    }
    for (let v = 0; v < vc; v++) {
      const o = v * 3;
      const len = Math.hypot(nOut[o], nOut[o + 1], nOut[o + 2]);
      if (len > 1e-6) {
        nOut[o] /= len; nOut[o + 1] /= len; nOut[o + 2] /= len;
      } else {
        nOut[o + 1] = 1.0;
      }
    }
    return nOut;
  }

  // Step E2b: Post-extraction deterministic planar regularization (floor, multi-level ceiling, scanned walls, corner creases)
  {
    const snapNormals = computeUnitNormals();
    const hasWallFace = new Uint8Array(vCount);
    const hasCeilFace = new Uint8Array(vCount);
    const hasFloorFace = new Uint8Array(vCount);
    for (let t = 0; t < triCount; t++) {
      const base = t * 3;
      const va = indices[base], vb = indices[base + 1], vc = indices[base + 2];
      const i0 = va * 3, i1 = vb * 3, i2 = vc * 3;
      const ux = vertices[i1] - vertices[i0], uy = vertices[i1 + 1] - vertices[i0 + 1], uz = vertices[i1 + 2] - vertices[i0 + 2];
      const vx = vertices[i2] - vertices[i0], vy = vertices[i2 + 1] - vertices[i0 + 1], vz = vertices[i2 + 2] - vertices[i0 + 2];
      const fnx = uy * vz - uz * vy, fny = uz * vx - ux * vz, fnz = ux * vy - uy * vx;
      const fLen = Math.hypot(fnx, fny, fnz);
      if (fLen <= 1e-6) continue;
      const ny = fny / fLen;
      if (Math.abs(ny) < 0.40) { hasWallFace[va] = 1; hasWallFace[vb] = 1; hasWallFace[vc] = 1; }
      else if (ny < -0.55) { hasCeilFace[va] = 1; hasCeilFace[vb] = 1; hasCeilFace[vc] = 1; }
      else if (ny > 0.55) { hasFloorFace[va] = 1; hasFloorFace[vb] = 1; hasFloorFace[vc] = 1; }
    }

    // Fit Floor Plane
    const floorYSamples = [];
    for (let v = 0; v < vCount; v++) {
      const py = vertices[v * 3 + 1];
      if (Math.abs(py - floorY) <= 0.14 && snapNormals[v * 3 + 1] > 0.80) floorYSamples.push(py);
    }
    floorYSamples.sort((a, b) => a - b);
    const yFloorFit = floorYSamples.length >= 40
      ? floorYSamples[Math.floor(floorYSamples.length / 2)]
      : floorY;

    // Fit up to 2 Horizontal Ceiling Planes (preserves coffered / multi-height ceilings)
    const ceilYSamples = [];
    const ceilBuckets = new Map();
    for (let v = 0; v < vCount; v++) {
      const py = vertices[v * 3 + 1];
      if (py >= ceilingY - 0.55 && py <= ceilingY + 0.55 && snapNormals[v * 3 + 1] < -0.80) {
        ceilYSamples.push(py);
        const bk = Math.round(py / 0.05);
        ceilBuckets.set(bk, (ceilBuckets.get(bk) || 0) + 1);
      }
    }
    const sortedCeilBuckets = Array.from(ceilBuckets.entries()).sort((a, b) => b[1] - a[1]);
    const ceilPeaks = [];
    for (const [bk, cnt] of sortedCeilBuckets) {
      if (cnt < 60 || ceilPeaks.length >= 2) continue;
      const y0 = bk * 0.05;
      if (ceilPeaks.some(yp => Math.abs(yp - y0) < 0.16)) continue;
      const localY = ceilYSamples.filter(y => Math.abs(y - y0) <= 0.08).sort((a, b) => a - b);
      if (localY.length >= 40) ceilPeaks.push(localY[Math.floor(localY.length / 2)]);
    }

    // Discover & Refine Vertical Wall Planes directly from scanned vertices
    const wallCands = [];
    const azHist = new Int32Array(72);
    for (let v = 0; v < vCount; v++) {
      const vo = v * 3;
      const px = vertices[vo], py = vertices[vo + 1], pz = vertices[vo + 2];
      if (py < floorY + 0.28 || py > ceilingY - 0.16) continue;
      const nx = snapNormals[vo], ny = snapNormals[vo + 1], nz = snapNormals[vo + 2];
      if (Math.abs(ny) >= 0.35) continue;
      const n2Len = Math.hypot(nx, nz);
      if (n2Len < 0.90) continue;
      const nx2 = nx / n2Len, nz2 = nz / n2Len;
      wallCands.push({ px, pz, nx2, nz2 });
      let ang = Math.atan2(nz2, nx2) * (180.0 / Math.PI);
      if (ang < 0) ang += 360.0;
      const bin = Math.min(71, Math.floor(ang / 5.0));
      azHist[bin]++;
    }

    const candDirs = [];
    function addCandDir(nx, nz) {
      const len = Math.hypot(nx, nz);
      if (len < 1e-6) return;
      const ux = nx / len, uz = nz / len;
      if (candDirs.some(d => d[0] * ux + d[1] * uz > 0.992)) return;
      candDirs.push([ux, uz]);
    }
    for (const w of walls) {
      addCandDir(w.inX, w.inZ);
      addCandDir(-w.inX, -w.inZ);
    }
    const azBins = Array.from({ length: 72 }, (_, i) => [i, azHist[i]]).sort((a, b) => b[1] - a[1]);
    let azPicked = 0;
    for (const [bin, cnt] of azBins) {
      if (cnt < 50 || azPicked >= 8) break;
      const rad = (bin + 0.5) * (5.0 * Math.PI / 180.0);
      const ux = Math.cos(rad), uz = Math.sin(rad);
      if (candDirs.some(d => d[0] * ux + d[1] * uz > 0.966)) continue;
      addCandDir(ux, uz);
      azPicked++;
    }

    const refinedWalls = [];
    const fitStride = Math.max(1, Math.floor(wallCands.length / 12000));
    const fitWallCands = fitStride > 1 ? wallCands.filter((_, i) => i % fitStride === 0) : wallCands;
    const minBinCnt = Math.max(25, Math.floor(80 / fitStride));
    const minInlierCnt = Math.max(20, Math.floor(70 / fitStride));
    for (const [nx0, nz0] of candDirs) {
      const dBins = new Map();
      for (const wc of fitWallCands) {
        if (wc.nx2 * nx0 + wc.nz2 * nz0 < 0.88) continue;
        const bk = Math.round((wc.px * nx0 + wc.pz * nz0) / 0.06);
        dBins.set(bk, (dBins.get(bk) || 0) + 1);
      }
      const sortedDBins = Array.from(dBins.entries()).sort((a, b) => b[1] - a[1]);
      const pickedOffsets = [];
      for (const [bk, cnt] of sortedDBins) {
        if (cnt < minBinCnt) break;
        const dInit = bk * 0.06;
        if (pickedOffsets.some(dp => Math.abs(dp - dInit) < 0.35)) continue;
        pickedOffsets.push(dInit);

        let nxCur = nx0, nzCur = nz0, dCur = dInit;
        let inlierCount = 0;
        for (let iter = 0; iter < 2; iter++) {
          let wSum = 0, mx = 0, mz = 0;
          const act = [];
          for (const wc of fitWallCands) {
            const dotN = wc.nx2 * nxCur + wc.nz2 * nzCur;
            if (dotN < 0.88) continue;
            const sd = wc.px * nxCur + wc.pz * nzCur - dCur;
            const absSd = Math.abs(sd);
            if (absSd > 0.08) continue;
            const huber = absSd <= 0.03 ? 1.0 : 0.03 / absSd;
            const w = dotN * huber;
            mx += wc.px * w; mz += wc.pz * w; wSum += w;
            act.push([wc.px, wc.pz, w]);
          }
          inlierCount = act.length;
          if (inlierCount < minInlierCnt || wSum <= 1e-6) break;
          mx /= wSum; mz /= wSum;

          let sxx = 0, sxz = 0, szz = 0;
          for (const [px, pz, w] of act) {
            const dx = px - mx, dz = pz - mz;
            sxx += w * dx * dx; sxz += w * dx * dz; szz += w * dz * dz;
          }
          const trace = sxx + szz;
          const disc = Math.hypot(sxx - szz, 2.0 * sxz);
          const lMin = 0.5 * (trace - disc);
          let enx = szz - lMin, enz = -sxz;
          if (Math.hypot(enx, enz) < Math.hypot(-sxz, sxx - lMin)) {
            enx = -sxz; enz = sxx - lMin;
          }
          const eLen = Math.hypot(enx, enz);
          if (eLen > 1e-8) {
            enx /= eLen; enz /= eLen;
            if (enx * nx0 + enz * nz0 < 0) { enx = -enx; enz = -enz; }
            nxCur = enx; nzCur = enz;
          }
          let dSum = 0;
          for (const [px, pz, w] of act) dSum += (px * nxCur + pz * nzCur) * w;
          dCur = dSum / wSum;
        }
        if (inlierCount >= minInlierCnt) {
          let merged = false;
          for (let ri = 0; ri < refinedWalls.length; ri++) {
            const rw = refinedWalls[ri];
            if (rw.nx * nxCur + rw.nz * nzCur > 0.985 && Math.abs(rw.d - dCur) < 0.18) {
              if (inlierCount > rw.inliers) refinedWalls[ri] = { nx: nxCur, nz: nzCur, d: dCur, inliers: inlierCount };
              merged = true;
              break;
            }
          }
          if (!merged) refinedWalls.push({ nx: nxCur, nz: nzCur, d: dCur, inliers: inlierCount });
        }
      }
    }

    // Smooth, falloff-gated vertex projection onto fitted floor, ceilings, walls & corner intersections
    const snappedToCeil = new Uint8Array(vCount);
    const nextVerts = new Float32Array(vertices);
    for (let v = 0; v < vCount; v++) {
      if (isBoundary[v]) continue;
      const vo = v * 3;
      const px = vertices[vo], py = vertices[vo + 1], pz = vertices[vo + 2];
      const nx = snapNormals[vo], ny = snapNormals[vo + 1], nz = snapNormals[vo + 2];
      const isWallCeil = hasWallFace[v] && hasCeilFace[v];
      const isWallFloor = hasWallFace[v] && hasFloorFace[v];
      const isCreaseCorner = isWallCeil || isWallFloor;

      // Floor snap
      if ((ny > 0.80 || isWallFloor) && Math.abs(py - yFloorFit) <= 0.075) {
        const dFloor = Math.abs(py - yFloorFit);
        const wDist = smoothFalloff(dFloor, 0.04, 0.075);
        const wNorm = isWallFloor ? 0.85 : clamp((ny - 0.80) / 0.12, 0.0, 1.0) * 0.85;
        const dy = clamp((yFloorFit - py) * wDist * wNorm, -0.045, 0.045);
        nextVerts[vo + 1] += dy;
      }

      // Ceiling snap
      if ((ny < -0.80 || isWallCeil) && ceilPeaks.length > 0) {
        let bestCeil = ceilPeaks[0], bestCd = Math.abs(py - ceilPeaks[0]);
        for (let ci = 1; ci < ceilPeaks.length; ci++) {
          const cd = Math.abs(py - ceilPeaks[ci]);
          if (cd < bestCd) { bestCd = cd; bestCeil = ceilPeaks[ci]; }
        }
        if (bestCd <= 0.085) {
          const wDist = smoothFalloff(bestCd, 0.045, 0.085);
          const wNorm = isWallCeil ? 0.85 : clamp((-ny - 0.80) / 0.12, 0.0, 1.0) * 0.85;
          const dy = clamp((bestCeil - py) * wDist * wNorm, -0.045, 0.045);
          nextVerts[vo + 1] += dy;
          snappedToCeil[v] = 1;
        }
      }

      // Wall snap
      const nXZ = Math.hypot(nx, nz);
      if (nXZ > 0.35 && refinedWalls.length > 0) {
        const hx = nx / nXZ, hz = nz / nXZ;
        const minDot = isCreaseCorner ? 0.65 : 0.82;
        const maxSd = isCreaseCorner ? 0.085 : 0.075;
        let bestWall = null, bestAbsSd = maxSd, bestSd = 0, bestDot = 0;
        for (const rw of refinedWalls) {
          const dotH = hx * rw.nx + hz * rw.nz;
          if (dotH < minDot) continue;
          const sd = px * rw.nx + pz * rw.nz - rw.d;
          const absSd = Math.abs(sd);
          if (absSd <= bestAbsSd) {
            bestAbsSd = absSd; bestSd = sd; bestWall = rw; bestDot = dotH;
          }
        }
        if (bestWall) {
          const wDist = smoothFalloff(bestAbsSd, 0.04, maxSd);
          const wNorm = isCreaseCorner ? 0.85 : clamp((bestDot - 0.82) / 0.12, 0.0, 1.0) * 0.85;
          const shift = clamp(-bestSd * wDist * wNorm, -0.045, 0.045);
          nextVerts[vo] += bestWall.nx * shift;
          nextVerts[vo + 2] += bestWall.nz * shift;
        }
      }
    }
    vertices = nextVerts;

    // Gentle residual tangential Y smoothing only on corner creases outside fitted ceiling peaks
    const nextCrease = new Float32Array(vertices);
    for (let v = 0; v < vCount; v++) {
      if (isBoundary[v] || snappedToCeil[v] || !hasWallFace[v] || !hasCeilFace[v]) continue;
      const py = vertices[v * 3 + 1];
      if (py < ceilingY - 0.24 || py > ceilingY + 0.10) continue;
      let sumY = py, cntY = 1;
      for (const nb of neighbors[v]) {
        if (hasWallFace[nb] && hasCeilFace[nb]) {
          sumY += vertices[nb * 3 + 1];
          cntY++;
        }
      }
      if (cntY > 1) {
        const dy = clamp(sumY / cntY - py, -0.015, 0.015);
        nextCrease[v * 3 + 1] = py + dy;
      }
    }
    vertices = nextCrease;
  }

  const preNormals = computeUnitNormals();
  for (let pass = 0; pass < 2; pass++) {
    const nextVerts = new Float32Array(vertices);
    for (let v = 0; v < vCount; v++) {
      if (!isBoundary[v] || boundaryNeighbors[v].length !== 2) continue;
      const b0 = boundaryNeighbors[v][0] * 3, b1 = boundaryNeighbors[v][1] * 3;
      const vo = v * 3;
      const rdx = (vertices[b0] + vertices[b1]) * 0.5 - vertices[vo];
      const rdy = (vertices[b0 + 1] + vertices[b1 + 1]) * 0.5 - vertices[vo + 1];
      const rdz = (vertices[b0 + 2] + vertices[b1 + 2]) * 0.5 - vertices[vo + 2];
      const nx = preNormals[vo], ny = preNormals[vo + 1], nz = preNormals[vo + 2];
      const dotN = rdx * nx + rdy * ny + rdz * nz;
      let tx = rdx - nx * dotN, ty = rdy - ny * dotN, tz = rdz - nz * dotN;
      const dLen = Math.hypot(tx, ty, tz);
      if (dLen > 0.035) {
        const sc = 0.035 / dLen;
        tx *= sc; ty *= sc; tz *= sc;
      }
      nextVerts[vo] = vertices[vo] + tx * 0.35;
      nextVerts[vo + 1] = vertices[vo + 1] + ty * 0.35;
      nextVerts[vo + 2] = vertices[vo + 2] + tz * 0.35;
    }
    vertices = nextVerts;
  }

  // Step E3: Seal closed boundary loops inside room corners/ceiling (skip large architectural openings)
  function fillClosedMeshHoles(postNormals) {
    const dirSet = new Set();
    const boundaryNext = new Map();
    const tc = Math.floor(indices.length / 3);
    const edgeKey = (a, b) => a * 4294967296 + b;

    for (let t = 0; t < tc; t++) {
      const base = t * 3;
      const a = indices[base], b = indices[base + 1], c = indices[base + 2];
      dirSet.add(edgeKey(a, b));
      dirSet.add(edgeKey(b, c));
      dirSet.add(edgeKey(c, a));
    }

    for (let t = 0; t < tc; t++) {
      const base = t * 3;
      const vsTri = [indices[base], indices[base + 1], indices[base + 2]];
      for (let e = 0; e < 3; e++) {
        const a = vsTri[e], b = vsTri[(e + 1) % 3];
        if (!dirSet.has(edgeKey(b, a))) {
          let arr = boundaryNext.get(a);
          if (!arr) {
            arr = [];
            boundaryNext.set(a, arr);
          }
          arr.push(b);
        }
      }
    }

    const usedEdges = new Set();
    const extraVerts = [];
    const extraColors = [];
    const extraIndices = [];
    let nextVertIdx = Math.floor(vertices.length / 3);
    let holesFilled = 0;
    let holeCapTris = 0;

    for (const [startA, outs] of boundaryNext.entries()) {
      for (const firstB of outs) {
        const firstKey = edgeKey(startA, firstB);
        if (usedEdges.has(firstKey)) continue;

        const walkPath = [startA];
        const posInWalk = new Map([[startA, 0]]);
        let cur = firstB;
        let prev = startA;
        let loop = null;
        const maxWalk = fineDetail ? 720 : 360;

        while (walkPath.length < maxWalk) {
          if (posInWalk.has(cur)) {
            const cycStart = posInWalk.get(cur);
            loop = walkPath.slice(cycStart);
            break;
          }
          posInWalk.set(cur, walkPath.length);
          walkPath.push(cur);
          const nextCandidates = boundaryNext.get(cur);
          if (!nextCandidates || nextCandidates.length === 0) break;
          let picked = -1;
          const unusedCands = [];
          for (const cand of nextCandidates) {
            if (!usedEdges.has(edgeKey(cur, cand)) && cand !== prev) {
              unusedCands.push(cand);
            }
          }
          if (unusedCands.length === 1) {
            picked = unusedCands[0];
          } else if (unusedCands.length > 1) {
            // At a pinch vertex, prefer closing an active walk cycle, otherwise continue straightest
            const closingCand = unusedCands.find(c => posInWalk.has(c));
            if (closingCand !== undefined) {
              picked = closingCand;
            } else {
              const pPrev = prev * 3, pCur = cur * 3;
              let inX = vertices[pCur] - vertices[pPrev];
              let inY = vertices[pCur + 1] - vertices[pPrev + 1];
              let inZ = vertices[pCur + 2] - vertices[pPrev + 2];
              const inLen = Math.hypot(inX, inY, inZ) || 1;
              inX /= inLen; inY /= inLen; inZ /= inLen;
              let bestDot = -2;
              for (const cand of unusedCands) {
                const pCand = cand * 3;
                const ox = vertices[pCand] - vertices[pCur];
                const oy = vertices[pCand + 1] - vertices[pCur + 1];
                const oz = vertices[pCand + 2] - vertices[pCur + 2];
                const oLen = Math.hypot(ox, oy, oz) || 1;
                const dot = (ox * inX + oy * inY + oz * inZ) / oLen;
                if (dot > bestDot) {
                  bestDot = dot;
                  picked = cand;
                }
              }
            }
          }
          if (picked < 0) break;
          prev = cur;
          cur = picked;
        }

        usedEdges.add(firstKey);
        if (!loop) continue;
        for (let i = 0; i < loop.length; i++) {
          usedEdges.add(edgeKey(loop[i], loop[(i + 1) % loop.length]));
        }

        const m = loop.length;
        if (m < 3 || m > (fineDetail ? 520 : 260)) continue;

        let perim = 0;
        let minX = Number.MAX_VALUE, maxX = -Number.MAX_VALUE;
        let minY = Number.MAX_VALUE, maxY = -Number.MAX_VALUE;
        let minZ = Number.MAX_VALUE, maxZ = -Number.MAX_VALUE;
        let cx = 0, cy = 0, cz = 0;
        let cr = 0, cg = 0, cb = 0;
        let avgNx = 0, avgNy = 0, avgNz = 0;

        for (let i = 0; i < m; i++) {
          const vi = loop[i];
          const vj = loop[(i + 1) % m];
          const vo = vi * 3, wvo = vj * 3;
          const x = vertices[vo], y = vertices[vo + 1], z = vertices[vo + 2];
          perim += Math.hypot(vertices[wvo] - x, vertices[wvo + 1] - y, vertices[wvo + 2] - z);
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
          if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
          cx += x; cy += y; cz += z;
          cr += colors[vo]; cg += colors[vo + 1]; cb += colors[vo + 2];
          avgNx += postNormals[vo]; avgNy += postNormals[vo + 1]; avgNz += postNormals[vo + 2];
        }

        const bboxSpan = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
        const isGeneralHole = perim <= 4.5 && bboxSpan <= 1.6;
        const isElevatedBlindSpot = minY > floorY + 0.15 && perim <= 7.0 && bboxSpan <= 2.0;
        const isFloorHole = maxY <= floorY + 0.65 && perim <= 6.0 && bboxSpan <= 1.8;
        if (!isGeneralHole && !isElevatedBlindSpot && !isFloorHole) continue;
        const avgNLen = Math.hypot(avgNx, avgNy, avgNz);
        if (avgNLen < 1e-4) continue;
        avgNx /= avgNLen; avgNy /= avgNLen; avgNz /= avgNLen;

        cx /= m; cy /= m; cz /= m;
        cr /= m; cg /= m; cb /= m;

        const getPos = (idx) => {
          const baseV = Math.floor(vertices.length / 3);
          if (idx < baseV) {
            const o = idx * 3;
            return [vertices[o], vertices[o + 1], vertices[o + 2]];
          }
          const o = (idx - baseV) * 3;
          return [extraVerts[o], extraVerts[o + 1], extraVerts[o + 2]];
        };

        const emitCapOriented = (rawTris) => {
          let sx = 0, sy = 0, sz = 0;
          for (const [a, b, c] of rawTris) {
            const pa = getPos(a), pb = getPos(b), pc = getPos(c);
            const ux = pb[0] - pa[0], uy = pb[1] - pa[1], uz = pb[2] - pa[2];
            const vx = pc[0] - pa[0], vy = pc[1] - pa[1], vz = pc[2] - pa[2];
            sx += uy * vz - uz * vy;
            sy += uz * vx - ux * vz;
            sz += ux * vy - uy * vx;
          }
          const flip = (sx * avgNx + sy * avgNy + sz * avgNz) < 0;
          for (const [a, b, c] of rawTris) {
            if (flip) {
              extraIndices.push(a, c, b);
            } else {
              extraIndices.push(a, b, c);
            }
          }
          holesFilled++;
          holeCapTris += rawTris.length;
        };

        if (m === 3) {
          emitCapOriented([[loop[2], loop[1], loop[0]]]);
          continue;
        }

        if (m < 10) {
          const cIdx = nextVertIdx++;
          extraVerts.push(cx, cy, cz);
          extraColors.push(cr, cg, cb);
          const rawTris = [];
          for (let i = 0; i < m; i++) {
            rawTris.push([cIdx, loop[(i + 1) % m], loop[i]]);
          }
          emitCapOriented(rawTris);
          continue;
        }

        // 2-ring smoothed patch for closed holes and elevated blind spots (10 <= m <= 180)
        const cIdx = nextVertIdx++;
        extraVerts.push(cx, cy, cz);
        extraColors.push(cr, cg, cb);

        const ringStartIdx = nextVertIdx;
        const ringPos = new Float64Array(m * 3);
        const ringCol = new Float64Array(m * 3);
        for (let i = 0; i < m; i++) {
          const vo = loop[i] * 3;
          ringPos[i * 3] = 0.5 * (vertices[vo] + cx);
          ringPos[i * 3 + 1] = 0.5 * (vertices[vo + 1] + cy);
          ringPos[i * 3 + 2] = 0.5 * (vertices[vo + 2] + cz);
          ringCol[i * 3] = 0.5 * (colors[vo] + cr);
          ringCol[i * 3 + 1] = 0.5 * (colors[vo + 1] + cg);
          ringCol[i * 3 + 2] = 0.5 * (colors[vo + 2] + cb);
          nextVertIdx++;
        }

        let scx = cx, scy = cy, scz = cz;
        let scr = cr, scg = cg, scb = cb;
        for (let smoothPass = 0; smoothPass < 6; smoothPass++) {
          const nextRing = new Float64Array(ringPos);
          const nextRingCol = new Float64Array(ringCol);
          let ncx = 0, ncy = 0, ncz = 0;
          let ncr = 0, ncg = 0, ncb = 0;
          for (let i = 0; i < m; i++) {
            const prevIdx = ((i - 1 + m) % m) * 3;
            const nextIdx = ((i + 1) % m) * 3;
            const bIdx = loop[i] * 3;
            nextRing[i * 3] = (ringPos[prevIdx] + ringPos[nextIdx] + vertices[bIdx] + scx) * 0.25;
            nextRing[i * 3 + 1] = (ringPos[prevIdx + 1] + ringPos[nextIdx + 1] + vertices[bIdx + 1] + scy) * 0.25;
            nextRing[i * 3 + 2] = (ringPos[prevIdx + 2] + ringPos[nextIdx + 2] + vertices[bIdx + 2] + scz) * 0.25;
            nextRingCol[i * 3] = (ringCol[prevIdx] + ringCol[nextIdx] + colors[bIdx] + scr) * 0.25;
            nextRingCol[i * 3 + 1] = (ringCol[prevIdx + 1] + ringCol[nextIdx + 1] + colors[bIdx + 1] + scg) * 0.25;
            nextRingCol[i * 3 + 2] = (ringCol[prevIdx + 2] + ringCol[nextIdx + 2] + colors[bIdx + 2] + scb) * 0.25;
            ncx += nextRing[i * 3];
            ncy += nextRing[i * 3 + 1];
            ncz += nextRing[i * 3 + 2];
            ncr += nextRingCol[i * 3];
            ncg += nextRingCol[i * 3 + 1];
            ncb += nextRingCol[i * 3 + 2];
          }
          ringPos.set(nextRing);
          ringCol.set(nextRingCol);
          scx = ncx / m; scy = ncy / m; scz = ncz / m;
          scr = ncr / m; scg = ncg / m; scb = ncb / m;
        }

        const cExtraOff = (cIdx - Math.floor(vertices.length / 3)) * 3;
        extraVerts[cExtraOff] = scx;
        extraVerts[cExtraOff + 1] = scy;
        extraVerts[cExtraOff + 2] = scz;
        extraColors[cExtraOff] = scr;
        extraColors[cExtraOff + 1] = scg;
        extraColors[cExtraOff + 2] = scb;

        for (let i = 0; i < m; i++) {
          extraVerts.push(ringPos[i * 3], ringPos[i * 3 + 1], ringPos[i * 3 + 2]);
          extraColors.push(ringCol[i * 3], ringCol[i * 3 + 1], ringCol[i * 3 + 2]);
        }

        const rawTris = [];
        for (let i = 0; i < m; i++) {
          const iNext = (i + 1) % m;
          const b0 = loop[i], b1 = loop[iNext];
          const r0 = ringStartIdx + i, r1 = ringStartIdx + iNext;
          rawTris.push([b1, b0, r0]);
          rawTris.push([b1, r0, r1]);
          rawTris.push([r1, r0, cIdx]);
        }
        emitCapOriented(rawTris);
      }
    }

    if (extraIndices.length > 0) {
      const mergedVerts = new Float32Array(vertices.length + extraVerts.length);
      mergedVerts.set(vertices, 0);
      mergedVerts.set(extraVerts, vertices.length);
      const mergedColors = new Float32Array(colors.length + extraColors.length);
      mergedColors.set(colors, 0);
      mergedColors.set(extraColors, colors.length);
      const mergedIndices = new Int32Array(indices.length + extraIndices.length);
      mergedIndices.set(indices, 0);
      mergedIndices.set(extraIndices, indices.length);
      vertices = mergedVerts;
      colors = mergedColors;
      indices = mergedIndices;
    }

    console.error('[HoleFill]', JSON.stringify({ holesFilled, holeCapTris }));
  }

  fillClosedMeshHoles(computeUnitNormals());

  return { vertices, normals: computeUnitNormals(), colors, indices, fineDetail };
}

function colorCubeUV(r, g, b) {
  const r4 = clamp(Math.round(clamp(r, 0, 1) * 15), 0, 15);
  const g4 = clamp(Math.round(clamp(g, 0, 1) * 15), 0, 15);
  const b4 = clamp(Math.round(clamp(b, 0, 1) * 15), 0, 15);
  const tileX = (b4 & 3) * 16 + r4;
  const tileY = (b4 >> 2) * 16 + g4;
  return [(tileX * 4.0 + 2.0) / 256.0, (tileY * 4.0 + 2.0) / 256.0];
}

/** Grid points next to a jump in depth. A photo that is off by a few pixels paints the wrong object there. */
function depthEdgeMask(input) {
  const { gridCols: cols, gridRows: rows } = input.kf.meta;
  const depths = input.depths;
  const mask = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let lo = Infinity, hi = 0;
      for (let y = Math.max(0, r - 1); y <= Math.min(rows - 1, r + 1); y++) {
        for (let x = Math.max(0, c - 1); x <= Math.min(cols - 1, c + 1); x++) {
          const z = depths[y * cols + x];
          if (z > 0.30) { lo = Math.min(lo, z); hi = Math.max(hi, z); }
        }
      }
      if (hi - lo > 0.03 + 0.08 * lo) mask[r * cols + c] = 1;
    }
  }
  return mask;
}

/** How far in front of the surface a photo's own depth may be. Beyond this it shows another object. */
function occlusionTolerance(zCam) {
  return Math.max(0.14, 0.085 * zCam);
}

function buildTexturedSCM1V2(fusedMesh, alignedInputs, walls, floorY, ceilingHeight, minX, minZ) {
  const vCount = fusedMesh.vertices.length / 3;
  const triCount = fusedMesh.indices.length / 3;
  const maxWallY = floorY + ceilingHeight + 0.15;

  // 1. Per-wall dominant base paint RGB
  const wallRSamples = walls.map(() => []);
  const wallGSamples = walls.map(() => []);
  const wallBSamples = walls.map(() => []);
  for (let v = 0; v < vCount; v++) {
    const o = v * 3;
    const px = fusedMesh.vertices[o], py = fusedMesh.vertices[o + 1], pz = fusedMesh.vertices[o + 2];
    const nx = fusedMesh.normals[o], ny = fusedMesh.normals[o + 1], nz = fusedMesh.normals[o + 2];
    if (py < floorY + 0.35 || py > floorY + ceilingHeight - 0.08 || Math.abs(ny) >= 0.48) continue;
    let bestWall = -1, bestAbsDist = 0.16;
    for (let wIdx = 0; wIdx < walls.length; wIdx++) {
      const wall = walls[wIdx];
      if (nx * wall.inX + nz * wall.inZ <= 0.35) continue;
      const rx = px - wall.ax, rz = pz - wall.az;
      const proj = rx * wall.dirX + rz * wall.dirZ;
      if (proj < -0.10 || proj > wall.len + 0.10) continue;
      const dist = Math.abs(rx * wall.inX + rz * wall.inZ);
      if (dist <= bestAbsDist) {
        bestAbsDist = dist; bestWall = wIdx;
      }
    }
    if (bestWall >= 0) {
      wallRSamples[bestWall].push(fusedMesh.colors[o]);
      wallGSamples[bestWall].push(fusedMesh.colors[o + 1]);
      wallBSamples[bestWall].push(fusedMesh.colors[o + 2]);
    }
  }

  const wallBaseRGB = walls.map(() => [0.886, 0.867, 0.835]);
  const wallBaseLuma = walls.map(() => 0.85);
  const wallBaseHex = walls.map(() => '#e2ddd5');
  for (let w = 0; w < walls.length; w++) {
    if (wallRSamples[w].length >= 12) {
      wallRSamples[w].sort((a, b) => a - b);
      wallGSamples[w].sort((a, b) => a - b);
      wallBSamples[w].sort((a, b) => a - b);
      const mid = Math.floor(wallRSamples[w].length / 2);
      const r = wallRSamples[w][mid], g = wallGSamples[w][mid], b = wallBSamples[w][mid];
      wallBaseRGB[w] = [r, g, b];
      wallBaseLuma[w] = clamp(luma(r, g, b), 0.18, 0.95);
      const hex = [r, g, b].map(c => clamp(Math.round(c * 255), 31, 245).toString(16).padStart(2, '0')).join('');
      wallBaseHex[w] = '#' + hex;
    }
  }

  // 2. Per-vertex paint mask
  const vertWallIdx = new Int32Array(vCount).fill(-1);
  const rawMask = new Float32Array(vCount);
  const vertLuma = new Float32Array(vCount).fill(0.85);
  for (let v = 0; v < vCount; v++) {
    const o = v * 3;
    const px = fusedMesh.vertices[o], py = fusedMesh.vertices[o + 1], pz = fusedMesh.vertices[o + 2];
    const nx = fusedMesh.normals[o], ny = fusedMesh.normals[o + 1], nz = fusedMesh.normals[o + 2];
    if (py >= floorY + 0.01 && py <= maxWallY && Math.abs(ny) < 0.48) {
      let bestWall = -1, bestAbsDist = 0.16;
      for (let wIdx = 0; wIdx < walls.length; wIdx++) {
        const wall = walls[wIdx];
        if (nx * wall.inX + nz * wall.inZ <= 0.35) continue;
        const rx = px - wall.ax, rz = pz - wall.az;
        const proj = rx * wall.dirX + rz * wall.dirZ;
        if (proj < -0.10 || proj > wall.len + 0.10) continue;
        const absD = Math.abs(rx * wall.inX + rz * wall.inZ);
        if (absD <= bestAbsDist) {
          bestAbsDist = absD; bestWall = wIdx;
        }
      }
      if (bestWall >= 0) {
        vertWallIdx[v] = bestWall;
        vertLuma[v] = wallBaseLuma[bestWall];
        const planeFactor = smoothFalloff(bestAbsDist, 0.07, 0.16);
        const cr = fusedMesh.colors[o], cg = fusedMesh.colors[o + 1], cb = fusedMesh.colors[o + 2];
        const [br, bg, bb] = wallBaseRGB[bestWall];
        const rgbSum = Math.max(0.05, cr + cg + cb);
        const baseSum = Math.max(0.05, br + bg + bb);
        const chromaDist = Math.hypot(cr / rgbSum - br / baseSum, cg / rgbSum - bg / baseSum, cb / rgbSum - bb / baseSum);
        const chromaFactor = smoothFalloff(chromaDist, 0.055, 0.14);
        const lumaFactor = smoothFalloff(Math.abs(luma(cr, cg, cb) - wallBaseLuma[bestWall]), 0.16, 0.42);
        rawMask[v] = planeFactor * chromaFactor * lumaFactor;
        continue;
      }
    }
    if (Math.abs(py - floorY) <= 0.11 && ny > 0.72) {
      vertWallIdx[v] = -2;
      rawMask[v] = smoothFalloff(Math.abs(py - floorY), 0.05, 0.11);
    }
  }

  const vertNeighbors = Array.from({ length: vCount }, () => new Set());
  for (let t = 0; t < triCount; t++) {
    const base = t * 3;
    const a = fusedMesh.indices[base], b = fusedMesh.indices[base + 1], c = fusedMesh.indices[base + 2];
    vertNeighbors[a].add(b); vertNeighbors[a].add(c);
    vertNeighbors[b].add(a); vertNeighbors[b].add(c);
    vertNeighbors[c].add(a); vertNeighbors[c].add(b);
  }
  let smoothedMask = new Float32Array(rawMask);
  for (let pass = 0; pass < 2; pass++) {
    const nextMask = new Float32Array(smoothedMask);
    for (let v = 0; v < vCount; v++) {
      const wIdx = vertWallIdx[v];
      if (wIdx < 0 && wIdx !== -2) continue;
      let acc = smoothedMask[v] * 2.0, wSum = 2.0;
      for (const nb of vertNeighbors[v]) {
        if (vertWallIdx[nb] === wIdx) { acc += smoothedMask[nb]; wSum += 1.0; }
      }
      nextMask[v] = acc / wSum;
    }
    smoothedMask = nextMask;
  }

  // 3. Projective multi-view texture selection + blown-out highlight penalty
  const kCount = alignedInputs.length;
  const kfExposureWeight = new Float32Array(kCount).fill(1.0);
  for (let k = 0; k < kCount; k++) {
    const rgbGrid = alignedInputs[k].kf.rgbGrid;
    let lumaSum = 0, blownCount = 0, sampleCount = 0;
    for (let idx = 0; idx < rgbGrid.length; idx += 12) {
      const l = luma(rgbGrid[idx], rgbGrid[idx + 1], rgbGrid[idx + 2]);
      lumaSum += l;
      if (l > 0.94) blownCount++;
      sampleCount++;
    }
    if (sampleCount > 0) {
      const meanLuma = lumaSum / sampleCount;
      const blownFrac = blownCount / sampleCount;
      let eq = 1.0;
      if (meanLuma < 0.24) eq *= Math.max(0.55, meanLuma / 0.24);
      if (blownFrac > 0.12) eq *= Math.max(0.60, 1.0 - (blownFrac - 0.12) * 1.6);
      kfExposureWeight[k] = eq;
    }
  }
  // Smeared photos lose to sharp ones that see the same surface. meta.sharpness is measured on the full photo
  // (cloud worker, or sharpness.json beside a local scan); photos without it are left as they are.
  // The median is over the main photos only, so extra fill-in photos (textureWeight) do not shift their weights
  const sharpValues = alignedInputs
    .filter(input => input.textureWeight === undefined)
    .map(input => Number(input.kf.meta?.sharpness))
    .filter(v => Number.isFinite(v) && v > 0);
  if (sharpValues.length >= 3) {
    const medianSharp = [...sharpValues].sort((a, b) => a - b)[Math.floor(sharpValues.length / 2)];
    for (let k = 0; k < kCount; k++) {
      const s = Number(alignedInputs[k].kf.meta?.sharpness);
      if (Number.isFinite(s) && s > 0) {
        kfExposureWeight[k] *= clamp(Math.pow(s / medianSharp, SHARPNESS_WEIGHT_POWER), 0.35, 1.25);
      }
    }
  }
  // Fill-in photos (input.textureWeight < 1) win a surface only where the main photos see it badly or not at all
  for (let k = 0; k < kCount; k++) {
    const w = alignedInputs[k].textureWeight;
    if (Number.isFinite(w)) kfExposureWeight[k] *= w;
  }

  // How well a photo fits a surface point: 1 when its own depth agrees, lower when it does not or an object edge is near
  const edgeMasks = alignedInputs.map(depthEdgeMask);
  function photoFit(k, proj, zKf) {
    const meta = alignedInputs[k].kf.meta;
    const c = clamp(Math.round(proj.fxGrid), 0, meta.gridCols - 1);
    const r = clamp(Math.round(proj.fyGrid), 0, meta.gridRows - 1);
    const edgeFactor = edgeMasks[k][r * meta.gridCols + c] ? 0.35 : 1.0;
    if (zKf === null) return edgeFactor * 0.5;
    const tol = 0.02 + 0.03 * proj.zCam;
    const excess = Math.max(0, Math.abs(proj.zCam - zKf) - tol);
    return edgeFactor * Math.max(0.03, 1.0 - excess / (2.0 * tol));
  }

  const topCandidates = Array.from({ length: triCount }, () => []);
  const assignedKf = new Int32Array(triCount).fill(-1);
  const anyFallbackKf = new Int32Array(triCount).fill(-1);
  const faceNormals = new Float32Array(triCount * 3);

  for (let t = 0; t < triCount; t++) {
    const base = t * 3;
    const i0 = fusedMesh.indices[base] * 3, i1 = fusedMesh.indices[base + 1] * 3, i2 = fusedMesh.indices[base + 2] * 3;
    const p0x = fusedMesh.vertices[i0], p0y = fusedMesh.vertices[i0 + 1], p0z = fusedMesh.vertices[i0 + 2];
    const p1x = fusedMesh.vertices[i1], p1y = fusedMesh.vertices[i1 + 1], p1z = fusedMesh.vertices[i1 + 2];
    const p2x = fusedMesh.vertices[i2], p2y = fusedMesh.vertices[i2 + 1], p2z = fusedMesh.vertices[i2 + 2];
    const cx = (p0x + p1x + p2x) / 3, cy = (p0y + p1y + p2y) / 3, cz = (p0z + p1z + p2z) / 3;
    const ux = p1x - p0x, uy = p1y - p0y, uz = p1z - p0z;
    const vx = p2x - p0x, vy = p2y - p0y, vz = p2z - p0z;
    let fnx = uy * vz - uz * vy, fny = uz * vx - ux * vz, fnz = ux * vy - uy * vx;
    const fnLen = Math.hypot(fnx, fny, fnz);
    if (fnLen > 1e-6) { fnx /= fnLen; fny /= fnLen; fnz /= fnLen; }
    else { fnx = fusedMesh.normals[i0]; fny = fusedMesh.normals[i0 + 1]; fnz = fusedMesh.normals[i0 + 2]; }
    faceNormals[t * 3] = fnx; faceNormals[t * 3 + 1] = fny; faceNormals[t * 3 + 2] = fnz;

    const strictCands = [];
    const relaxedCands = [];
    let anyBestKf = -1, anyBestScore = -Number.MAX_VALUE;

    for (let k = 0; k < kCount; k++) {
      const input = alignedInputs[k];
      const kf = input.kf;
      const meta = kf.meta;
      const tcx = meta.cameraPos[0] - cx, tcy = meta.cameraPos[1] - cy, tcz = meta.cameraPos[2] - cz;
      const tcLen = Math.hypot(tcx, tcy, tcz);
      if (tcLen <= 1e-4) continue;
      const cosView = (fnx * tcx + fny * tcy + fnz * tcz) / tcLen;
      if (cosView < -0.06) continue;

      // the centre first: most photos do not see it, and then the corners need no projecting (same result)
      const prC = projectWorldPoint(cx, cy, cz, meta, true);
      if (!prC || prC.u < 0 || prC.u > 1 || prC.v < 0 || prC.v > 1) continue;
      const pr0 = projectWorldPoint(p0x, p0y, p0z, meta, true);
      const pr1 = projectWorldPoint(p1x, p1y, p1z, meta, true);
      const pr2 = projectWorldPoint(p2x, p2y, p2z, meta, true);
      if (!pr0 || !pr1 || !pr2) continue;

      const inBoundsAny =
        prC.u >= 0 && prC.u <= 1 && prC.v >= 0 && prC.v <= 1 &&
        pr0.u >= -0.08 && pr0.u <= 1.08 && pr0.v >= -0.08 && pr0.v <= 1.08 &&
        pr1.u >= -0.08 && pr1.u <= 1.08 && pr1.v >= -0.08 && pr1.v <= 1.08 &&
        pr2.u >= -0.08 && pr2.u <= 1.08 && pr2.v >= -0.08 && pr2.v <= 1.08;
      if (!inBoundsAny) continue;

      let expW = kfExposureWeight[k];
      const cRGB = sampleKeyframeRGB(meta, kf.rgbGrid, clamp(prC.fxGrid, 0, meta.gridCols - 1.001), clamp(prC.fyGrid, 0, meta.gridRows - 1.001));
      if (cRGB) {
        // Nearly or fully white here: another photo of the same spot still has its colour
        const l = luma(cRGB[0], cRGB[1], cRGB[2]);
        if (CLIP_AWARE) expW *= l > 0.88 ? Math.max(0.06, 1 - (l - 0.88) / 0.09) : 1;
        else if (l > 0.95) expW *= 0.25;
      }

      const centerDist = Math.max(Math.abs(prC.u - 0.5), Math.abs(prC.v - 0.5)) * 2.0;
      const centerFactor = Math.max(0.35, 1.0 - 0.45 * centerDist);
      const calPen = 1.0 + meta.medianRelError * 2.5;
      let pitchFactor = 1.0;
      if (Math.abs(fny) < 0.50) {
        const absFwdY = Math.abs(meta.cameraFwd[1]);
        if (absFwdY > 0.38) {
          pitchFactor = Math.max(0.12, 1.0 - (absFwdY - 0.38) * 2.0);
        }
      } else if (fny < -0.60) {
        if (meta.cameraFwd[1] < 0.38) {
          pitchFactor = Math.max(0.06, 1.0 - (0.38 - meta.cameraFwd[1]) * 2.5);
        }
      } else if (fny > 0.60) {
        if (meta.cameraFwd[1] > -0.35) {
          pitchFactor = Math.max(0.06, 1.0 - (meta.cameraFwd[1] + 0.35) * 2.2);
        }
      }

      const zKf = sampleAlignedDepth(meta, input.depths, input.validMask, prC.fxGrid, prC.fyGrid);
      const fit = photoFit(k, prC, zKf);
      const isOccluded = zKf !== null && prC.zCam - zKf > occlusionTolerance(prC.zCam);
      if (isOccluded) {
        // Shows something in front of this surface: the blended colour of all views is better than this photo
      } else if (cosView >= 0.04) {
        const obliquePenalty = cosView >= 0.12 ? 1.0 : 0.20;
        const anyScore = (fit * Math.max(0.05, cosView + 0.20) * centerFactor * expW * pitchFactor * obliquePenalty) / Math.max(0.5, prC.zCam);
        if (anyScore > anyBestScore) { anyBestScore = anyScore; anyBestKf = k; }
      } else if (cosView >= -0.06 && zKf !== null && Math.abs(prC.zCam - zKf) <= Math.max(0.18, 0.10 * prC.zCam)) {
        const anyScore = (0.05 * centerFactor * expW * pitchFactor * 0.08) / Math.max(0.5, prC.zCam);
        if (anyScore > anyBestScore) { anyBestScore = anyScore; anyBestKf = k; }
      }

      const inBoundsStrict =
        pr0.u >= 0.015 && pr0.u <= 0.985 && pr0.v >= 0.015 && pr0.v <= 0.985 &&
        pr1.u >= 0.015 && pr1.u <= 0.985 && pr1.v >= 0.015 && pr1.v <= 0.985 &&
        pr2.u >= 0.015 && pr2.u <= 0.985 && pr2.v >= 0.015 && pr2.v <= 0.985 &&
        pr0.zCam >= 0.35 && pr0.zCam <= 5.4 &&
        pr1.zCam >= 0.35 && pr1.zCam <= 5.4 &&
        pr2.zCam >= 0.35 && pr2.zCam <= 5.4;

      if (inBoundsStrict && cosView >= 0.15) {
        if (zKf !== null) {
          const occTol = Math.max(0.24, 0.15 * prC.zCam);
          if (Math.abs(prC.zCam - zKf) <= occTol && (prC.zCam - zKf) <= Math.max(0.24, 0.12 * prC.zCam)) {
            const score = (fit * Math.pow(cosView, 1.8) * centerFactor * expW * pitchFactor) / (Math.pow(Math.max(0.5, prC.zCam), 0.75) * calPen);
            strictCands.push({ kfIdx: k, score });
            continue;
          }
        } else if (cosView >= 0.20 && meta.gridCols > 0 && meta.gridRows > 0) {
          const nc = clamp(Math.round(prC.fxGrid), 0, meta.gridCols - 1);
          const nr = clamp(Math.round(prC.fyGrid), 0, meta.gridRows - 1);
          const rawZ = input.depths[nr * meta.gridCols + nc];
          if (rawZ >= 0.40 && rawZ <= 5.2 && Math.abs(prC.zCam - rawZ) <= Math.max(0.32, 0.20 * prC.zCam) && (prC.zCam - rawZ) <= Math.max(0.26, 0.13 * prC.zCam)) {
            const score = (fit * 0.65 * Math.pow(cosView, 1.8) * centerFactor * expW * pitchFactor) / (Math.pow(Math.max(0.5, prC.zCam), 0.75) * calPen);
            strictCands.push({ kfIdx: k, score });
            continue;
          }
        }
      }

      const inBoundsRelaxed =
        pr0.u >= -0.03 && pr0.u <= 1.03 && pr0.v >= -0.03 && pr0.v <= 1.03 &&
        pr1.u >= -0.03 && pr1.u <= 1.03 && pr1.v >= -0.03 && pr1.v <= 1.03 &&
        pr2.u >= -0.03 && pr2.u <= 1.03 && pr2.v >= -0.03 && pr2.v <= 1.03 &&
        pr0.zCam >= 0.25 && pr0.zCam <= 6.2 &&
        pr1.zCam >= 0.25 && pr1.zCam <= 6.2 &&
        pr2.zCam >= 0.25 && pr2.zCam <= 6.2;
      if (cosView >= 0.12 && inBoundsRelaxed) {
        let occOk = true;
        if (zKf !== null) occOk = Math.abs(prC.zCam - zKf) <= Math.max(0.60, 0.35 * prC.zCam) && !isOccluded;
        if (occOk) {
          const score = (fit * Math.pow(cosView, 1.8) * centerFactor * expW * pitchFactor) / (Math.max(0.5, prC.zCam) * calPen);
          relaxedCands.push({ kfIdx: k, score });
        }
      }
    }

    anyFallbackKf[t] = anyBestKf;
    if (strictCands.length > 0) {
      strictCands.sort((a, b) => b.score - a.score);
      topCandidates[t] = strictCands.slice(0, 4);
      assignedKf[t] = strictCands[0].kfIdx;
    } else if (relaxedCands.length > 0) {
      relaxedCands.sort((a, b) => b.score - a.score);
      topCandidates[t] = relaxedCands.slice(0, 3);
      assignedKf[t] = relaxedCands[0].kfIdx;
    }
  }

  // 4. Edge-based adjacency + 12-pass MRF + 24-pass connected propagation + 4-pass cleanup
  const edgeToTris = new Map();
  const triNeighbors = Array.from({ length: triCount }, () => []);
  for (let t = 0; t < triCount; t++) {
    const base = t * 3;
    const a = fusedMesh.indices[base], b = fusedMesh.indices[base + 1], c = fusedMesh.indices[base + 2];
    for (const ek of [edgeKeyBig(a, b), edgeKeyBig(b, c), edgeKeyBig(c, a)]) {
      const ex = edgeToTris.get(ek);
      if (ex) {
        if (ex[1] < 0) {
          ex[1] = t;
          triNeighbors[ex[0]].push(t);
          triNeighbors[t].push(ex[0]);
        }
      } else {
        edgeToTris.set(ek, [t, -1]);
      }
    }
  }

  function runMRFPasses(passes) {
    for (let pass = 0; pass < passes; pass++) {
      const nextAssigned = new Int32Array(assignedKf);
      for (let t = 0; t < triCount; t++) {
        const cur = assignedKf[t];
        const cands = topCandidates[t];
        if (cur < 0 || !cands.length) continue;
        const bestScore = cands[0].score;
        const fnx = faceNormals[t * 3], fny = faceNormals[t * 3 + 1], fnz = faceNormals[t * 3 + 2];
        const votes = new Map();
        const nbs = triNeighbors[t];
        for (let j = 0; j < nbs.length; j++) {
          const nb = nbs[j];
          const nbKf = assignedKf[nb];
          if (nbKf >= 0) {
            const dot = fnx * faceNormals[nb * 3] + fny * faceNormals[nb * 3 + 1] + fnz * faceNormals[nb * 3 + 2];
            const flatW = dot > 0.72 ? 5 : (dot > 0.35 ? 2 : 1);
            votes.set(nbKf, (votes.get(nbKf) || 0) + flatW);
          }
        }
        const curVotes = votes.get(cur) || 0;
        let chosen = cur, chosenVotes = curVotes;
        for (const cand of cands) {
          if (cand.score < bestScore * 0.25) continue;
          const v = votes.get(cand.kfIdx) || 0;
          if (v > chosenVotes && (v >= 2 || (curVotes === 0 && v >= 1))) {
            chosen = cand.kfIdx; chosenVotes = v;
          }
        }
        nextAssigned[t] = chosen;
      }
      assignedKf.set(nextAssigned);
    }
  }

  function absorbSmallTexturePatches(maxPatchTris) {
    const visited = new Uint8Array(triCount);
    for (let startT = 0; startT < triCount; startT++) {
      const patchKf = assignedKf[startT];
      if (patchKf < 0 || visited[startT]) continue;
      visited[startT] = 1;
      const comp = [startT];
      let head = 0;
      const borderVotes = new Map();

      while (head < comp.length) {
        const t = comp[head++];
        const nbs = triNeighbors[t];
        for (let j = 0; j < nbs.length; j++) {
          const nb = nbs[j];
          const nbKf = assignedKf[nb];
          if (nbKf === patchKf) {
            if (!visited[nb]) {
              visited[nb] = 1;
              comp.push(nb);
            }
          } else if (nbKf >= 0) {
            borderVotes.set(nbKf, (borderVotes.get(nbKf) || 0) + 1);
          }
        }
      }

      let patchSize = comp.length;
      if (fusedMesh.fineDetail) {
        let area = 0;
        for (const t of comp) area += triangleAreaAt(fusedMesh.indices, fusedMesh.vertices, t);
        patchSize = area / (VOXEL_SIZE * VOXEL_SIZE / 2);
      }
      if (patchSize >= maxPatchTris || borderVotes.size === 0) continue;
      const sortedNbs = Array.from(borderVotes.entries()).sort((a, b) => b[1] - a[1]);

      for (const t of comp) {
        const base = t * 3;
        const i0 = fusedMesh.indices[base] * 3;
        const i1 = fusedMesh.indices[base + 1] * 3;
        const i2 = fusedMesh.indices[base + 2] * 3;
        const p0x = fusedMesh.vertices[i0], p0y = fusedMesh.vertices[i0 + 1], p0z = fusedMesh.vertices[i0 + 2];
        const p1x = fusedMesh.vertices[i1], p1y = fusedMesh.vertices[i1 + 1], p1z = fusedMesh.vertices[i1 + 2];
        const p2x = fusedMesh.vertices[i2], p2y = fusedMesh.vertices[i2 + 1], p2z = fusedMesh.vertices[i2 + 2];
        const cx = (p0x + p1x + p2x) / 3, cy = (p0y + p1y + p2y) / 3, cz = (p0z + p1z + p2z) / 3;
        const fnx = faceNormals[t * 3], fny = faceNormals[t * 3 + 1], fnz = faceNormals[t * 3 + 2];

        for (const [candKf] of sortedNbs) {
          const input = alignedInputs[candKf];
          const meta = input.kf.meta;
          const tcx = meta.cameraPos[0] - cx, tcy = meta.cameraPos[1] - cy, tcz = meta.cameraPos[2] - cz;
          const tcLen = Math.hypot(tcx, tcy, tcz);
          if (tcLen <= 1e-4) continue;
          const cosView = (fnx * tcx + fny * tcy + fnz * tcz) / tcLen;
          if (cosView < 0.12) continue;

          const pr0 = projectWorldPoint(p0x, p0y, p0z, meta, true);
          const pr1 = projectWorldPoint(p1x, p1y, p1z, meta, true);
          const pr2 = projectWorldPoint(p2x, p2y, p2z, meta, true);
          const prC = projectWorldPoint(cx, cy, cz, meta, true);
          if (!pr0 || !pr1 || !pr2 || !prC) continue;
          if (pr0.u < -0.01 || pr0.u > 1.01 || pr0.v < -0.01 || pr0.v > 1.01 ||
              pr1.u < -0.01 || pr1.u > 1.01 || pr1.v < -0.01 || pr1.v > 1.01 ||
              pr2.u < -0.01 || pr2.u > 1.01 || pr2.v < -0.01 || pr2.v > 1.01) continue;
          if (pr0.zCam < 0.25 || pr0.zCam > 6.2 || pr1.zCam < 0.25 || pr1.zCam > 6.2 || pr2.zCam < 0.25 || pr2.zCam > 6.2) continue;

          const zKf = sampleAlignedDepth(meta, input.depths, input.validMask, prC.fxGrid, prC.fyGrid);
          if (photoFit(candKf, prC, zKf) < 0.5) continue;
          if (zKf !== null && (Math.abs(prC.zCam - zKf) > Math.max(0.55, 0.32 * prC.zCam) || (prC.zCam - zKf) > occlusionTolerance(prC.zCam))) continue;

          assignedKf[t] = candKf;
          break;
        }
      }
    }
  }

  runMRFPasses(fusedMesh.fineDetail ? 40 : 20);
  absorbSmallTexturePatches(160);

  for (let pass = 0; pass < 24; pass++) {
    const filled = new Int32Array(assignedKf);
    let changed = false;
    for (let t = 0; t < triCount; t++) {
      if (assignedKf[t] >= 0) continue;
      const base = t * 3;
      const i0 = fusedMesh.indices[base] * 3, i1 = fusedMesh.indices[base + 1] * 3, i2 = fusedMesh.indices[base + 2] * 3;
      const p0x = fusedMesh.vertices[i0], p0y = fusedMesh.vertices[i0 + 1], p0z = fusedMesh.vertices[i0 + 2];
      const p1x = fusedMesh.vertices[i1], p1y = fusedMesh.vertices[i1 + 1], p1z = fusedMesh.vertices[i1 + 2];
      const p2x = fusedMesh.vertices[i2], p2y = fusedMesh.vertices[i2 + 1], p2z = fusedMesh.vertices[i2 + 2];
      const cx = (p0x + p1x + p2x) / 3, cy = (p0y + p1y + p2y) / 3, cz = (p0z + p1z + p2z) / 3;
      const fnx = faceNormals[t * 3], fny = faceNormals[t * 3 + 1], fnz = faceNormals[t * 3 + 2];
      for (const nb of triNeighbors[t]) {
        const nbKf = assignedKf[nb];
        if (nbKf < 0) continue;
        const inputNb = alignedInputs[nbKf];
        const meta = inputNb.kf.meta;
        const tcx = meta.cameraPos[0] - cx, tcy = meta.cameraPos[1] - cy, tcz = meta.cameraPos[2] - cz;
        const tcLen = Math.hypot(tcx, tcy, tcz);
        if (tcLen <= 1e-4) continue;
        const nDot = fnx * faceNormals[nb * 3] + fny * faceNormals[nb * 3 + 1] + fnz * faceNormals[nb * 3 + 2];
        const cosView = (fnx * tcx + fny * tcy + fnz * tcz) / tcLen;
        if (cosView < (nDot >= 0.35 ? -0.05 : 0.12)) continue;
        const pr0 = projectWorldPoint(p0x, p0y, p0z, meta, true);
        const pr1 = projectWorldPoint(p1x, p1y, p1z, meta, true);
        const pr2 = projectWorldPoint(p2x, p2y, p2z, meta, true);
        const prC = projectWorldPoint(cx, cy, cz, meta, true);
        if (pr0 && pr1 && pr2 && prC &&
            pr0.u >= -0.04 && pr0.u <= 1.04 && pr0.v >= -0.04 && pr0.v <= 1.04 &&
            pr1.u >= -0.04 && pr1.u <= 1.04 && pr1.v >= -0.04 && pr1.v <= 1.04 &&
            pr2.u >= -0.04 && pr2.u <= 1.04 && pr2.v >= -0.04 && pr2.v <= 1.04) {
          const zKf = sampleAlignedDepth(meta, inputNb.depths, inputNb.validMask, prC.fxGrid, prC.fyGrid);
          if (zKf !== null && (Math.abs(prC.zCam - zKf) > Math.max(0.75, 0.42 * prC.zCam) || (prC.zCam - zKf) > occlusionTolerance(prC.zCam))) continue;
          filled[t] = nbKf; changed = true; break;
        }
      }
    }
    assignedKf.set(filled);
    if (!changed) break;
  }

  for (let t = 0; t < triCount; t++) {
    if (assignedKf[t] < 0 && anyFallbackKf[t] >= 0) {
      assignedKf[t] = anyFallbackKf[t];
    }
  }

  // Front-facing boundary photo inheritance for genuine blind-spot caps
  for (let pass = 0; pass < 16; pass++) {
    const filled = new Int32Array(assignedKf);
    let changed = false;
    for (let t = 0; t < triCount; t++) {
      if (assignedKf[t] >= 0) continue;
      const base = t * 3;
      const i0 = fusedMesh.indices[base] * 3, i1 = fusedMesh.indices[base + 1] * 3, i2 = fusedMesh.indices[base + 2] * 3;
      const p0x = fusedMesh.vertices[i0], p0y = fusedMesh.vertices[i0 + 1], p0z = fusedMesh.vertices[i0 + 2];
      const p1x = fusedMesh.vertices[i1], p1y = fusedMesh.vertices[i1 + 1], p1z = fusedMesh.vertices[i1 + 2];
      const p2x = fusedMesh.vertices[i2], p2y = fusedMesh.vertices[i2 + 1], p2z = fusedMesh.vertices[i2 + 2];
      const cx = (p0x + p1x + p2x) / 3, cy = (p0y + p1y + p2y) / 3, cz = (p0z + p1z + p2z) / 3;
      const fnx = faceNormals[t * 3], fny = faceNormals[t * 3 + 1], fnz = faceNormals[t * 3 + 2];
      for (const nb of triNeighbors[t]) {
        const nbKf = assignedKf[nb];
        if (nbKf < 0) continue;
        const meta = alignedInputs[nbKf].kf.meta;
        const tcx = meta.cameraPos[0] - cx, tcy = meta.cameraPos[1] - cy, tcz = meta.cameraPos[2] - cz;
        const tcLen = Math.hypot(tcx, tcy, tcz);
        if (tcLen <= 1e-4) continue;
        const cosView = (fnx * tcx + fny * tcy + fnz * tcz) / tcLen;
        if (cosView < 0.02) continue;
        const pr0 = projectWorldPoint(p0x, p0y, p0z, meta, true);
        const pr1 = projectWorldPoint(p1x, p1y, p1z, meta, true);
        const pr2 = projectWorldPoint(p2x, p2y, p2z, meta, true);
        const prC = projectWorldPoint(cx, cy, cz, meta, true);
        if (prC) {
          const zKf = sampleAlignedDepth(meta, alignedInputs[nbKf].depths, alignedInputs[nbKf].validMask, prC.fxGrid, prC.fyGrid);
          if (zKf !== null && prC.zCam - zKf > occlusionTolerance(prC.zCam)) continue;
        }
        if (pr0 && pr1 && pr2 &&
            pr0.u >= -0.02 && pr0.u <= 1.02 && pr0.v >= -0.02 && pr0.v <= 1.02 &&
            pr1.u >= -0.02 && pr1.u <= 1.02 && pr1.v >= -0.02 && pr1.v <= 1.02 &&
            pr2.u >= -0.02 && pr2.u <= 1.02 && pr2.v >= -0.02 && pr2.v <= 1.02 &&
            pr0.zCam >= 0.22 && pr0.zCam <= 6.5 &&
            pr1.zCam >= 0.22 && pr1.zCam <= 6.5 &&
            pr2.zCam >= 0.22 && pr2.zCam <= 6.5) {
          filled[t] = nbKf; changed = true; break;
        }
      }
    }
    assignedKf.set(filled);
    if (!changed) break;
  }

  runMRFPasses(fusedMesh.fineDetail ? 16 : 8);
  absorbSmallTexturePatches(110);

  // Compute highlight-safe maximum gain cap per keyframe from 95th-percentile luminance
  const kfMaxSafeGain = new Float64Array(kCount).fill(1.38);
  for (let k = 0; k < kCount; k++) {
    const rgb = alignedInputs[k].kf.rgbGrid;
    const lumas = [];
    for (let i = 0; i < rgb.length; i += 9) {
      lumas.push(luma(rgb[i], rgb[i + 1], rgb[i + 2]));
    }
    if (lumas.length >= 20) {
      lumas.sort((a, b) => a - b);
      const p95 = lumas[Math.floor(lumas.length * 0.95)];
      kfMaxSafeGain[k] = clamp(0.98 / Math.max(0.15, p95), 1.0, 1.38);
    }
  }

  // Global per-keyframe RGB exposure & white-balance equalization (Huber-weighted, highlight-capped)
  const seamPairs = [];
  for (const [ek, pair] of edgeToTris.entries()) {
    if (pair[1] < 0) continue;
    const k0 = assignedKf[pair[0]], k1 = assignedKf[pair[1]];
    if (k0 < 0 || k1 < 0 || k0 === k1 || k0 >= kCount || k1 >= kCount) continue;
    const vA = ek % 4294967296, vB = Math.floor(ek / 4294967296);
    if (vA >= vCount || vB >= vCount) continue;
    const mx = (fusedMesh.vertices[vA * 3] + fusedMesh.vertices[vB * 3]) * 0.5;
    const my = (fusedMesh.vertices[vA * 3 + 1] + fusedMesh.vertices[vB * 3 + 1]) * 0.5;
    const mz = (fusedMesh.vertices[vA * 3 + 2] + fusedMesh.vertices[vB * 3 + 2]) * 0.5;
    const kf0 = alignedInputs[k0].kf, kf1 = alignedInputs[k1].kf;
    const pr0 = projectWorldPoint(mx, my, mz, kf0.meta, true);
    const pr1 = projectWorldPoint(mx, my, mz, kf1.meta, true);
    if (!pr0 || !pr1) continue;
    const rgb0 = sampleKeyframeRGB(kf0.meta, kf0.rgbGrid, pr0.fxGrid, pr0.fyGrid);
    const rgb1 = sampleKeyframeRGB(kf1.meta, kf1.rgbGrid, pr1.fxGrid, pr1.fyGrid);
    if (!rgb0 || !rgb1) continue;
    const l0 = luma(rgb0[0], rgb0[1], rgb0[2]), l1 = luma(rgb1[0], rgb1[1], rgb1[2]);
    if (l0 < 0.04 || l0 > 0.94 || l1 < 0.04 || l1 > 0.94) continue;
    if (Math.min(...rgb0) < 0.03 || Math.min(...rgb1) < 0.03) continue;
    seamPairs.push([k0, k1, rgb0, rgb1]);
    if (seamPairs.length >= 40000) break;
  }

  let keyframeColorGains = Array.from({ length: kCount }, () => [1.0, 1.0, 1.0]);
  if (seamPairs.length >= 8) {
    const activeKfs = new Set();
    for (const sp of seamPairs) { activeKfs.add(sp[0]); activeKfs.add(sp[1]); }
    const reg = 0.25;
    for (let it = 0; it < 32; it++) {
      const num = Array.from({ length: kCount }, () => [reg, reg, reg]);
      const den = Array.from({ length: kCount }, () => [reg, reg, reg]);
      for (const [k0, k1, r0, r1] of seamPairs) {
        const g0 = keyframeColorGains[k0], g1 = keyframeColorGains[k1];
        for (let ch = 0; ch < 3; ch++) {
          const diff = Math.abs(g0[ch] * r0[ch] - g1[ch] * r1[ch]);
          const hw = diff <= 0.10 ? 1.0 : (0.10 / diff);
          const cross = hw * r0[ch] * r1[ch];
          num[k0][ch] += cross * g1[ch]; den[k0][ch] += hw * r0[ch] * r0[ch];
          num[k1][ch] += cross * g0[ch]; den[k1][ch] += hw * r1[ch] * r1[ch];
        }
      }
      const nextGains = keyframeColorGains.map(g => [...g]);
      const logSum = [0, 0, 0];
      let activeCount = 0;
      for (const k of activeKfs) {
        const maxG = kfMaxSafeGain[k];
        for (let ch = 0; ch < 3; ch++) {
          const target = num[k][ch] / Math.max(1e-4, den[k][ch]);
          const damped = keyframeColorGains[k][ch] * 0.4 + target * 0.6;
          nextGains[k][ch] = clamp(damped, 0.58, maxG);
          logSum[ch] += Math.log(nextGains[k][ch]);
        }
        activeCount++;
      }
      if (activeCount > 0) {
        const meanInv = logSum.map(ls => Math.exp(-ls / activeCount));
        for (const k of activeKfs) {
          const maxG = kfMaxSafeGain[k];
          for (let ch = 0; ch < 3; ch++) {
            nextGains[k][ch] = clamp(nextGains[k][ch] * meanInv[ch], 0.58, maxG);
          }
          const gLum = 0.2126 * nextGains[k][0] + 0.7152 * nextGains[k][1] + 0.0722 * nextGains[k][2];
          for (let ch = 0; ch < 3; ch++) {
            nextGains[k][ch] = clamp(nextGains[k][ch], Math.max(0.58, gLum * 0.94), Math.min(maxG, gLum * 1.06));
          }
        }
      }
      keyframeColorGains = nextGains;
    }
  }

  // 5. Group triangles per keyframe + front-facing fallback chunk (cull back-facing TSDF back-shells)
  const camCentroid = [0, 0, 0];
  if (kCount > 0) {
    for (let k = 0; k < kCount; k++) {
      const cp = alignedInputs[k].kf.meta.cameraPos;
      camCentroid[0] += cp[0]; camCentroid[1] += cp[1]; camCentroid[2] += cp[2];
    }
    camCentroid[0] /= kCount; camCentroid[1] /= kCount; camCentroid[2] /= kCount;
  }

  function isBackFacingFallbackTri(t) {
    const base = t * 3;
    const i0 = fusedMesh.indices[base] * 3, i1 = fusedMesh.indices[base + 1] * 3, i2 = fusedMesh.indices[base + 2] * 3;
    const cx = (fusedMesh.vertices[i0] + fusedMesh.vertices[i1] + fusedMesh.vertices[i2]) / 3;
    const cy = (fusedMesh.vertices[i0 + 1] + fusedMesh.vertices[i1 + 1] + fusedMesh.vertices[i2 + 1]) / 3;
    const cz = (fusedMesh.vertices[i0 + 2] + fusedMesh.vertices[i1 + 2] + fusedMesh.vertices[i2 + 2]) / 3;
    const fnx = faceNormals[t * 3], fny = faceNormals[t * 3 + 1], fnz = faceNormals[t * 3 + 2];

    let hasViewingKf = false;
    let bestViewDot = -2.0;
    for (let k = 0; k < kCount; k++) {
      const meta = alignedInputs[k].kf.meta;
      const prC = projectWorldPoint(cx, cy, cz, meta, true);
      if (!prC || prC.u < 0 || prC.u > 1 || prC.v < 0 || prC.v > 1 || prC.zCam < 0.25 || prC.zCam > 6.5) continue;
      hasViewingKf = true;
      const dx = meta.cameraPos[0] - cx, dy = meta.cameraPos[1] - cy, dz = meta.cameraPos[2] - cz;
      const dl = Math.hypot(dx, dy, dz);
      if (dl > 1e-4) {
        const d = (fnx * dx + fny * dy + fnz * dz) / dl;
        if (d > bestViewDot) bestViewDot = d;
      }
    }
    const cdx = camCentroid[0] - cx, cdy = camCentroid[1] - cy, cdz = camCentroid[2] - cz;
    const cdl = Math.hypot(cdx, cdy, cdz) || 1.0;
    const toCenterDot = (fnx * cdx + fny * cdy + fnz * cdz) / cdl;
    return (hasViewingKf ? bestViewDot : toCenterDot) < -0.05;
  }

  const trisByKf = Array.from({ length: kCount }, () => []);
  const fallbackTris = [];
  let culledBackfaceFallbackTris = 0;
  for (let t = 0; t < triCount; t++) {
    const k = assignedKf[t];
    if (k >= 0 && k < kCount) {
      trisByKf[k].push(t);
    } else if (isBackFacingFallbackTri(t)) {
      culledBackfaceFallbackTris++;
    } else {
      fallbackTris.push(t);
    }
  }

  const packedChunks = [];
  for (let k = 0; k < kCount; k++) {
    const triList = trisByKf[k];
    if (!triList.length) continue;
    const kf = alignedInputs[k].kf;
    const meta = kf.meta;
    const gain = keyframeColorGains[k];

    let remap = new Int32Array(vCount).fill(-1);
    let localToOrig = [];
    let chunkVerts8 = [];
    let chunkIndices = [];
    let nextVert = 0;

    function flushChunk() {
      const triAligned = Math.floor(chunkIndices.length / 3) * 3;
      if (triAligned >= 3 && nextVert >= 3) {
        if (triAligned < chunkIndices.length) chunkIndices.length = triAligned;
        packedChunks.push({
          kfIdx: k,
          textureFile: kf.textureFile || `kf_${k}.jpg`,
          texWidth: meta.texWidth,
          texHeight: meta.texHeight,
          colorGain: gain,
          verts8: chunkVerts8,
          localToOrig,
          indices: chunkIndices,
          vertexCount: nextVert
        });
      }
      remap = new Int32Array(vCount).fill(-1);
      localToOrig = []; chunkVerts8 = []; chunkIndices = []; nextVert = 0;
    }

    for (const t of triList) {
      if (nextVert + 3 >= 65500) flushChunk();
      const base = t * 3;
      const triVerts = [fusedMesh.indices[base], fusedMesh.indices[base + 1], fusedMesh.indices[base + 2]];
      const localIdx = [];
      let validTri = true;
      for (const origV of triVerts) {
        let mapped = remap[origV];
        if (mapped < 0) {
          const o = origV * 3;
          const px = fusedMesh.vertices[o], py = fusedMesh.vertices[o + 1], pz = fusedMesh.vertices[o + 2];
          const proj = projectWorldPoint(px, py, pz, meta, true);
          if (!proj) { validTri = false; break; }
          mapped = nextVert++;
          remap[origV] = mapped;
          localToOrig.push(origV);
          chunkVerts8.push(
            px - minX, Math.max(-0.05, py - floorY), pz - minZ,
            clamp(proj.u, 0.002, 0.998), clamp(proj.v, 0.002, 0.998),
            smoothedMask[origV], vertWallIdx[origV], vertLuma[origV]
          );
        }
        localIdx.push(mapped);
      }
      if (validTri && localIdx.length === 3) {
        chunkIndices.push(localIdx[0], localIdx[1], localIdx[2]);
      } else if (isBackFacingFallbackTri(t)) {
        culledBackfaceFallbackTris++;
      } else {
        fallbackTris.push(t);
      }
    }
    flushChunk();
  }
  console.error('[TextureFallback]', JSON.stringify({ culledBackfaceFallbackTris, keptFallbackTris: fallbackTris.length }));

  if (fallbackTris.length > 0) {
    // 6-pass boundary-anchored Laplacian RGB smoothing on untextured hole_fill vertices
    let smoothFbColors = new Float32Array(fusedMesh.colors);
    const isTexturedVert = new Uint8Array(vCount);
    for (let t = 0; t < triCount; t++) {
      const k = assignedKf[t];
      if (k >= 0 && k < kCount) {
        const base = t * 3;
        isTexturedVert[fusedMesh.indices[base]] = 1;
        isTexturedVert[fusedMesh.indices[base + 1]] = 1;
        isTexturedVert[fusedMesh.indices[base + 2]] = 1;
      }
    }
    const untexturedSet = new Set();
    for (const t of fallbackTris) {
      const base = t * 3;
      for (let m = 0; m < 3; m++) {
        const vi = fusedMesh.indices[base + m];
        if (!isTexturedVert[vi]) untexturedSet.add(vi);
      }
    }
    const untexturedVerts = Array.from(untexturedSet);
    for (let i = 0; i < untexturedVerts.length; i++) {
      const vo = untexturedVerts[i] * 3;
      const lum = luma(smoothFbColors[vo], smoothFbColors[vo + 1], smoothFbColors[vo + 2]);
      if (lum > 0.80) {
        const over = lum - 0.80;
        const targetLum = 0.80 + 0.08 * (over / (0.08 + over));
        const sc = targetLum / Math.max(1e-4, lum);
        smoothFbColors[vo] *= sc;
        smoothFbColors[vo + 1] *= sc;
        smoothFbColors[vo + 2] *= sc;
      }
    }
    for (let pass = 0; pass < 10; pass++) {
      const nextCols = new Float32Array(smoothFbColors);
      for (let i = 0; i < untexturedVerts.length; i++) {
        const v = untexturedVerts[i];
        const vo = v * 3;
        let sr = smoothFbColors[vo], sg = smoothFbColors[vo + 1], sb = smoothFbColors[vo + 2];
        let wSum = 1.0;
        for (const nb of vertNeighbors[v]) {
          const no = nb * 3;
          sr += smoothFbColors[no]; sg += smoothFbColors[no + 1]; sb += smoothFbColors[no + 2];
          wSum += 1.0;
        }
        nextCols[vo] = sr / wSum;
        nextCols[vo + 1] = sg / wSum;
        nextCols[vo + 2] = sb / wSum;
      }
      smoothFbColors = nextCols;
    }

    let chunkVerts8 = [], chunkIndices = [], fallbackVertGains = [], nextVert = 0;
    function flushFallbackChunk() {
      const triAligned = Math.floor(chunkIndices.length / 3) * 3;
      if (triAligned >= 3 && nextVert >= 3) {
        if (triAligned < chunkIndices.length) chunkIndices.length = triAligned;
        packedChunks.push({
          kfIdx: -1,
          textureFile: 'hole_fill.jpg',
          texWidth: 256,
          texHeight: 256,
          colorGain: [1, 1, 1],
          verts8: chunkVerts8,
          localToOrig: null,
          fallbackVertGains,
          indices: chunkIndices,
          vertexCount: nextVert
        });
      }
      chunkVerts8 = []; chunkIndices = []; fallbackVertGains = []; nextVert = 0;
    }
    for (const t of fallbackTris) {
      if (nextVert + 3 >= 65500) flushFallbackChunk();
      const base = t * 3;
      const i0 = fusedMesh.indices[base], i1 = fusedMesh.indices[base + 1], i2 = fusedMesh.indices[base + 2];
      const ar = (smoothFbColors[i0 * 3] + smoothFbColors[i1 * 3] + smoothFbColors[i2 * 3]) / 3;
      const ag = (smoothFbColors[i0 * 3 + 1] + smoothFbColors[i1 * 3 + 1] + smoothFbColors[i2 * 3 + 1]) / 3;
      const ab = (smoothFbColors[i0 * 3 + 2] + smoothFbColors[i1 * 3 + 2] + smoothFbColors[i2 * 3 + 2]) / 3;
      const r4 = clamp(Math.round(clamp(ar, 0, 1) * 15), ar > 0.02 ? 1 : 0, 15);
      const g4 = clamp(Math.round(clamp(ag, 0, 1) * 15), ag > 0.02 ? 1 : 0, 15);
      const b4 = clamp(Math.round(clamp(ab, 0, 1) * 15), ab > 0.02 ? 1 : 0, 15);
      const tileX = (b4 & 3) * 16 + r4;
      const tileY = (b4 >> 2) * 16 + g4;
      const uTile = (tileX * 4.0 + 2.0) / 256.0;
      const vTile = (tileY * 4.0 + 2.0) / 256.0;
      const tR = Math.max(1.0 / 15.0, r4 / 15.0);
      const tG = Math.max(1.0 / 15.0, g4 / 15.0);
      const tB = Math.max(1.0 / 15.0, b4 / 15.0);
      for (const origV of [i0, i1, i2]) {
        const o = origV * 3;
        const vIdx = nextVert++;
        chunkVerts8.push(
          fusedMesh.vertices[o] - minX,
          Math.max(-0.05, fusedMesh.vertices[o + 1] - floorY),
          fusedMesh.vertices[o + 2] - minZ,
          uTile, vTile,
          smoothedMask[origV], vertWallIdx[origV], vertLuma[origV]
        );
        fallbackVertGains.push(
          clamp(smoothFbColors[o] / tR, 0.42, 2.25),
          clamp(smoothFbColors[o + 1] / tG, 0.42, 2.25),
          clamp(smoothFbColors[o + 2] / tB, 0.42, 2.25)
        );
        chunkIndices.push(vIdx);
      }
    }
    flushFallbackChunk();
  }

  // 6. Waechter Per-Vertex Seam Color Blending (SCM1 v2)
  const origVertRefs = new Map();
  for (let cIdx = 0; cIdx < packedChunks.length; cIdx++) {
    const pc = packedChunks[cIdx];
    pc.logGains = new Float32Array(pc.vertexCount * 3);
    pc.isPinned = new Uint8Array(pc.vertexCount);
    if (pc.kfIdx < 0 || !pc.localToOrig) continue;
    for (let lv = 0; lv < pc.localToOrig.length; lv++) {
      const ov = pc.localToOrig[lv];
      let arr = origVertRefs.get(ov);
      if (!arr) { arr = []; origVertRefs.set(ov, arr); }
      arr.push([cIdx, lv]);
    }
  }

  let seamVertsCount = 0;
  let seamDeltaSum = 0;
  let seamSamplesCount = 0;
  const loLog = Math.log(0.58), hiLog = Math.log(1.30);

  for (const [ov, refs] of origVertRefs.entries()) {
    if (refs.length < 2) continue;
    const o = ov * 3;
    const px = fusedMesh.vertices[o], py = fusedMesh.vertices[o + 1], pz = fusedMesh.vertices[o + 2];
    const samples = [];
    for (const [cIdx, lv] of refs) {
      const pc = packedChunks[cIdx];
      const kf = alignedInputs[pc.kfIdx].kf;
      const meta = kf.meta;
      const proj = projectWorldPoint(px, py, pz, meta, true);
      if (!proj) continue;
      const rgb = sampleKeyframeRGB(meta, kf.rgbGrid, clamp(proj.fxGrid, 0, meta.gridCols - 1.001), clamp(proj.fyGrid, 0, meta.gridRows - 1.001));
      if (!rgb) continue;
      const c = [rgb[0] * pc.colorGain[0], rgb[1] * pc.colorGain[1], rgb[2] * pc.colorGain[2]];
      const lum = luma(c[0], c[1], c[2]);
      if (Math.min(c[0], c[1], c[2]) >= 0.03 && lum >= 0.03 && lum <= 0.94) {
        samples.push([cIdx, lv, c, lum]);
      }
    }
    if (samples.length < 2) continue;
    const cMean = [0, 0, 0];
    for (const s of samples) {
      cMean[0] += s[2][0]; cMean[1] += s[2][1]; cMean[2] += s[2][2];
    }
    cMean[0] /= samples.length; cMean[1] /= samples.length; cMean[2] /= samples.length;
    seamVertsCount++;
    for (const [cIdx, lv, c, lumC] of samples) {
      seamDeltaSum += (Math.abs(c[0] - cMean[0]) + Math.abs(c[1] - cMean[1]) + Math.abs(c[2] - cMean[2])) / 3;
      seamSamplesCount++;
      const pc = packedChunks[cIdx];
      pc.isPinned[lv] = 1;
      const hiDamp = lumC > 0.72 ? clamp((0.92 - lumC) / 0.20, 0.0, 1.0) : 1.0;
      const rawLogs = [0, 0, 0];
      for (let ch = 0; ch < 3; ch++) {
        let rawLog = Math.log(Math.max(0.04, cMean[ch]) / Math.max(0.04, c[ch]));
        if (rawLog > 0) rawLog *= hiDamp;
        rawLogs[ch] = rawLog;
      }
      const mLog = (rawLogs[0] + rawLogs[1] + rawLogs[2]) / 3.0;
      for (let ch = 0; ch < 3; ch++) {
        pc.logGains[lv * 3 + ch] = clamp(clamp(rawLogs[ch], mLog - 0.11, mLog + 0.11), loLog, hiLog);
      }
    }
  }

  for (const pc of packedChunks) {
    if (pc.kfIdx < 0) continue;
    const adj = Array.from({ length: pc.vertexCount }, () => new Set());
    for (let i = 0; i < pc.indices.length; i += 3) {
      const a = pc.indices[i], b = pc.indices[i + 1], c = pc.indices[i + 2];
      adj[a].add(b); adj[a].add(c);
      adj[b].add(a); adj[b].add(c);
      adj[c].add(a); adj[c].add(b);
    }
    for (let it = 0; it < 40; it++) {
      const next = new Float32Array(pc.logGains);
      for (let v = 0; v < pc.vertexCount; v++) {
        if (pc.isPinned[v]) continue;
        const nbs = adj[v];
        if (nbs.size === 0) continue;
        let sr = 0, sg = 0, sb = 0;
        for (const nb of nbs) {
          sr += pc.logGains[nb * 3]; sg += pc.logGains[nb * 3 + 1]; sb += pc.logGains[nb * 3 + 2];
        }
        const den = nbs.size + 0.008;
        next[v * 3] = sr / den; next[v * 3 + 1] = sg / den; next[v * 3 + 2] = sb / den;
      }
      pc.logGains.set(next);
    }
  }

  // 7. Serialize SCM1 v2 binary (44 bytes/vert + 2 bytes/idx)
  const totalVerts = packedChunks.reduce((s, p) => s + p.vertexCount, 0);
  const totalIndices = packedChunks.reduce((s, p) => s + p.indices.length, 0);
  const binBuf = Buffer.allocUnsafe(16 + totalVerts * 44 + totalIndices * 2);
  binBuf.writeUInt32LE(0x53434d31, 0);
  binBuf.writeUInt32LE(2, 4);
  binBuf.writeUInt32LE(totalVerts, 8);
  binBuf.writeUInt32LE(totalIndices, 12);

  let fOff = 16;
  let iOff = 16 + totalVerts * 44;
  let vertOffset = 0, indexOffset = 0;
  const kfManifests = [];

  for (let outIdx = 0; outIdx < packedChunks.length; outIdx++) {
    const pc = packedChunks[outIdx];
    const g = pc.colorGain;
    for (let v = 0; v < pc.vertexCount; v++) {
      const b8 = v * 8;
      for (let k = 0; k < 8; k++) {
        binBuf.writeFloatLE(pc.verts8[b8 + k], fOff);
        fOff += 4;
      }
      for (let ch = 0; ch < 3; ch++) {
        const gainVal = pc.kfIdx >= 0
          ? clamp(g[ch] * Math.exp(pc.logGains[v * 3 + ch]), 0.55, 1.38)
          : (pc.fallbackVertGains ? pc.fallbackVertGains[v * 3 + ch] : 1.0);
        binBuf.writeFloatLE(gainVal, fOff);
        fOff += 4;
      }
    }
    for (let idx = 0; idx < pc.indices.length; idx++) {
      binBuf.writeUInt16LE(pc.indices[idx], iOff);
      iOff += 2;
    }
    kfManifests.push({
      id: `kf-${outIdx}`,
      textureFile: pc.textureFile,
      width: pc.texWidth,
      height: pc.texHeight,
      vertexOffset: vertOffset,
      vertexCount: pc.vertexCount,
      indexOffset: indexOffset,
      indexCount: pc.indices.length,
      colorGain: g.map(x => Math.round(x * 1000) / 1000)
    });
    vertOffset += pc.vertexCount;
    indexOffset += pc.indices.length;
  }

  return {
    binBuf,
    manifest: {
      version: 2,
      triangleCount: Math.floor(totalIndices / 3),
      vertexCount: totalVerts,
      wallBaseColors: wallBaseHex,
      keyframes: kfManifests
    },
    stats: {
      totalTris: Math.floor(totalIndices / 3),
      holeFillTris: fallbackTris.length,
      chunks: packedChunks.length,
      seamVerts: seamVertsCount,
      avgPreSeamDeltaRGB: seamSamplesCount > 0 ? +(seamDeltaSum / seamSamplesCount).toFixed(4) : 0
    }
  };
}

async function resolveScanDir(requestedId) {
  const debugRoot = path.resolve(process.cwd(), '.scan-debug');
  if (requestedId) {
    const dir = path.join(debugRoot, requestedId);
    await fs.access(dir);
    return { scanId: requestedId, dir };
  }
  const entries = await fs.readdir(debugRoot, { withFileTypes: true });
  const dirs = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const full = path.join(debugRoot, ent.name);
    const stat = await fs.stat(full);
    dirs.push({ scanId: ent.name, dir: full, mtimeMs: stat.mtimeMs });
  }
  dirs.sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (!dirs.length) throw new Error('No scans in .scan-debug/');
  return dirs[0];
}

async function main() {
  const t0 = Date.now();
  const requestedId = process.argv.slice(2).find(a => !a.startsWith('-')) || '';
  const { scanId, dir } = await resolveScanDir(requestedId);
  const rawBytes = await fs.readFile(path.join(dir, 'raw_scan.scraw'));
  const { header, keyframes, depthOnlyFrames = [] } = parseSCR1Bundle(rawBytes);

  // One-time backup of original iPhone-built outputs
  const meshPath = path.join(dir, 'mesh.bin');
  const meshBackup = path.join(dir, 'mesh.iphone.bin');
  try { await fs.access(meshBackup); } catch {
    try { await fs.copyFile(meshPath, meshBackup); } catch {}
  }
  const previewPath = path.join(dir, 'room-preview.json');
  const previewBackup = path.join(dir, 'room-preview.iphone.json');
  try { await fs.access(previewBackup); } catch {
    try { await fs.copyFile(previewPath, previewBackup); } catch {}
  }

  const polygon = header.polygon || [];
  const floorY = Number(header.floorY) || 0;
  const ceilingHeight = Number(header.ceilingHeight) || 2.6;
  const minX = Number(header.minX) || 0;
  const minZ = Number(header.minZ) || 0;
  const walls = buildWallSegments(polygon);
  const maxWallY = floorY + ceilingHeight + 0.15;

  try {
    const sharpness = JSON.parse(await fs.readFile(path.join(dir, 'sharpness.json'), 'utf8'));
    keyframes.forEach((kf, k) => {
      if (Number.isFinite(sharpness[k])) kf.meta.sharpness = sharpness[k];
    });
  } catch {}

  const filtered = keyframes.map(filterKeyframeGrid);
  const alignedInputs = alignAllKeyframes(keyframes, filtered, walls, floorY, maxWallY);
  const alignedDepthOnly = alignDepthOnlyFrames(depthOnlyFrames, alignedInputs, floorY);
  const tsdfInputs = alignedDepthOnly.length ? alignedInputs.concat(alignedDepthOnly) : alignedInputs;
  const fusedMesh = reconstructTSDF(
    dropPointsAboveCeiling(tsdfInputs, floorY, ceilingHeight),
    polygon,
    floorY,
    ceilingHeight
  );
  if (!fusedMesh) throw new Error('TSDF reconstruction returned null');

  const out = buildTexturedSCM1V2(fusedMesh, alignedInputs, walls, floorY, ceilingHeight, minX, minZ);
  await fs.writeFile(meshPath, out.binBuf);

  const previewJson = JSON.parse(await fs.readFile(previewPath, 'utf8'));
  previewJson.metadata = previewJson.metadata || {};
  previewJson.metadata.scanMesh = out.manifest;
  await fs.writeFile(previewPath, JSON.stringify(previewJson, null, 2));

  console.log(JSON.stringify({
    scanId,
    elapsedMs: Date.now() - t0,
    meshBinBytes: out.binBuf.byteLength,
    depthOnlyInputCount: depthOnlyFrames.length,
    depthOnlyAcceptedCount: alignedDepthOnly.length,
    ...out.stats
  }, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error(err instanceof Error ? err.stack || err.message : err);
    process.exit(1);
  });
}
