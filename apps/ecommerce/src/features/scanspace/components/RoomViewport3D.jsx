import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PixelRatio, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { GLView } from 'expo-gl';
import { File } from 'expo-file-system';
import { Ionicons } from '@expo/vector-icons';
import * as THREE from 'three';
import { GlassSurface } from '@/components/ui/GlassSurface';
import { Radii } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { distance, footprint, inside, placementValid, roomCenter, scannedPlacementValid, segmentDistance, signedArea } from '../core/domain';
import { carried, CONTACT_SHADOW_MARGIN, contactShadowPixels, floorScraps, inSlices, isMovedFromScan, joinedPieces, offFloorScraps, offWallSpikes, patchInRoom, patchRimToWalls, scanEdgeFade, scanWalls, segmentScanObjectsSteps, strayBits, wallBulges, wallScraps, wallBulgesAhead } from '../core/scanObjects';
import { computeFloorTintColor, createProceduralSurfaceTexture, loadPbrFloorMaps } from '../core/glTextures';
import { loadCrisp, loadScanMeshAssets } from '../core/scanMeshLoader';
import { bitsLeftLying, chunkShape, findScanFloorSteps, finish, ghostsWithoutThings, grownOutline, LYING_PIECE_M, PIECE_LOW_M, scanFloorTop, trianglesOf } from '../core/scanFloor';
import { ALL_WALLS, createWallPaintUniforms, createWallSheet, glowPlaces, roomForGlow, setWallPaint, WALL_BIT_GLSL, WALL_PAINT_GLSL, wallGlowSteps, wallPaintSteps } from './scanWallPaint';
import { buildFloorCutSteps, buildFloorLightMap, buildFloorShade, buildRoomMirror, createScanFloorMaterial, cutOldFloor, floorLay, keepFloorLikePieceFloorSteps, pieceFloorOdds, pieceFloorOddsSteps, roomOnly, scanExposure, STAND_TALL, withoutFloorBase, withoutOldFloor } from './scanFloorMaterial';
import { compactScanTextures } from '../core/scanTextureCompactor';
import { joinParts, packStage2 } from '../core/stage2Atlas';
import { applyRegroup, dragOutline, dragOutlineSteps, fillOnTop, keepInRoom, keepWallBits, outermost, outlineOf, roomCheck, thingsOnTop } from '../core/pieceLayout';
import { createCover, giveBall, hitsAlong, RigidGroup, showInView } from './roomParts';
import { createPackedLayer } from './scanSplats';
import { createSheetUniforms, setFlatSheets, sheetUnder } from './flatSheets';
import { createFlatSheets, readOnSheets, SURFACE_FRAGMENT_SHADER, SURFACE_VERTEX_SHADER } from './flatSheetMesh';
import { wallAt, wallFrames } from '../core/wallPaint';
import { storageGet, storageSet } from '@/lib/storage';

/** A small file of the room (a downloaded file; on the web, one the dev server serves) */
async function readText(uri) {
  if (Platform.OS === 'web') {
    const resp = await fetch(uri);
    if (!resp.ok) throw new Error(`${resp.status}`);
    return resp.text();
  }
  return new File(uri).text();
}

const SCAN_VERTEX_SHADER = `
precision highp float;
attribute vec3 aVertGain;
attribute float aFade;
attribute float aSheet;
varying float vFade;
varying float vSheet;
varying vec2 vUv;
varying vec3 vAt;
varying vec3 vNormal_;
varying vec3 vVertGain;
void main() {
  vUv = uv;
  vSheet = aSheet;
  vAt = position;
  vNormal_ = normal;
  vVertGain = aVertGain;
  vFade = aFade;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SCAN_FRAGMENT_SHADER = `
precision highp float;
uniform sampler2D uMap;
uniform float uShowPaint;
uniform float uMaxY;
uniform float uFeather;
varying float vFade;
varying float vSheet;
varying vec2 vUv;
varying vec3 vAt;
varying vec3 vNormal_;
varying vec3 vVertGain;
${WALL_PAINT_GLSL}
void main() {
  // (its part of the clean flat ceiling or a wall: see flatSheets.js)
  if (vSheet > 0.0) discard;
  if (vAt.y > uMaxY || (uMaxY < 500.0 && vAt.y > uMaxY - 0.55 && vNormal_.y < -0.50)) {
    discard;
  }
  vec3 lit = texture2D(uMap, vUv).rgb * vVertGain;
  vec3 over = max(vec3(0.0), lit - 0.85);
  vec3 knee = 0.85 + 0.15 * (over / (0.15 + over));
  vec3 tex = clamp(mix(lit, knee, step(vec3(0.85), lit)), 0.0, 1.0);
  // (beside the walls' flat pictures the scan is wall only where they are open: its ragged edge round a window)
  bool wall_ = uShowPaint > 0.5 && (uWallSheets < 0.5 || (vSheet < -0.2 && vNormal_.y < 0.7));
  vec3 outCol = wall_ ? paintWall(tex, vAt, vNormal_, cameraPosition, -1.0) : tex;
  // With filled room surfaces behind, the scanned walls/floor/ceiling fade out where they stop
  gl_FragColor = vec4(outCol, uFeather > 0.5 ? smoothstep(0.0, 1.0, vFade) : 1.0);
}
`;

/** Whether a wall has been given a new colour or finish. */
const isPainted = wall => Boolean(wall.material.productId || wall.scannedMaterial);

function paintFinishSheenByte(finish) {
  if (finish === 'Satin') return 68;
  if (finish === 'Eggshell') return 28;
  return 0;
}

function paintFinishRoughness(finish) {
  if (finish === 'Satin') return 0.56;
  if (finish === 'Eggshell') return 0.76;
  return 0.94;
}

function parseHexBytes(hex) {
  const clean = typeof hex === 'string' ? hex.replace('#', '') : '';
  if (!/^[0-9a-f]{6}$/i.test(clean)) return [238, 232, 221];
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16)
  ];
}

function createExpoRenderer(gl) {
  const width = gl.drawingBufferWidth || 1;
  const height = gl.drawingBufferHeight || 1;
  const canvasShim = {
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    style: {},
    addEventListener: () => {},
    removeEventListener: () => {}
  };
  const renderer = new THREE.WebGLRenderer({
    canvas: canvasShim,
    context: gl,
    antialias: true,
    alpha: false
  });
  // (asking for each shader's messages holds the phone up until it is made)
  renderer.debug.checkShaderErrors = __DEV__;
  renderer.setSize(width, height, false);
  renderer.setPixelRatio(1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  return renderer;
}

function buildBackingWallGeometry(wall, polySign, chunks) {
  const dx = wall.end.x - wall.start.x;
  const dz = wall.end.z - wall.start.z;
  const len = Math.hypot(dx, dz);
  if (len < 0.08) return buildWallGeometry(wall, polySign < 0);
  const tx = dx / len;
  const tz = dz / len;
  const inX = polySign >= 0 ? -tz : tz;
  const inZ = polySign >= 0 ? tx : -tx;
  const cellS = 0.25;
  const wallH = Math.max(0.2, wall.height);
  const cols = Math.max(1, Math.ceil(len / cellS));
  const rows = Math.max(1, Math.ceil(wallH / cellS));
  const wideCnt = new Int32Array(cols * rows);
  const behindCnt = new Int32Array(cols * rows);
  let totalWide = 0;

  if (Array.isArray(chunks)) {
    for (const ch of chunks) {
      const pos = ch.positions;
      for (let k = 0; k < pos.length; k += 6) {
        const py = pos[k + 1];
        if (py < 0 || py > wallH) continue;
        const px = pos[k];
        const pz = pos[k + 2];
        const proj = (px - wall.start.x) * tx + (pz - wall.start.z) * tz;
        if (proj < 0 || proj > len) continue;
        const sd = (px - wall.start.x) * inX + (pz - wall.start.z) * inZ;
        const c = Math.min(cols - 1, Math.floor(proj / cellS));
        const r = Math.min(rows - 1, Math.floor(py / cellS));
        const ci = r * cols + c;
        if (sd >= -0.24 && sd <= 0.85) {
          wideCnt[ci]++;
          totalWide++;
        } else if (sd < -0.24 && sd > -4.0) {
          behindCnt[ci]++;
        }
      }
    }
  }

  const colBandWide = new Int32Array(cols);
  const colTopBehindRow = new Int32Array(cols).fill(-1);
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      if (behindCnt[r * cols + c] >= 2 && r > colTopBehindRow[c]) colTopBehindRow[c] = r;
      if (r >= 1 && r < rows - 1) colBandWide[c] += wideCnt[r * cols + c];
    }
  }

  const isPhantomWall = Boolean(wall.inferred) || (totalWide / Math.max(0.5, len)) < 220;
  const colEmptyCut = new Uint8Array(cols);
  let cRun = 0;
  while (cRun < cols) {
    if (colBandWide[cRun] < 2) {
      let cEnd = cRun;
      while (cEnd < cols && colBandWide[cEnd] < 2) cEnd++;
      if (cEnd - cRun >= 3) {
        let adjBeh = false;
        for (let k = Math.max(0, cRun - 2); k <= Math.min(cols - 1, cEnd + 1); k++) {
          if (colTopBehindRow[k] >= 0) {
            adjBeh = true;
            break;
          }
        }
        if (adjBeh || isPhantomWall) {
          for (let k = cRun; k < cEnd; k++) colEmptyCut[k] = 1;
        }
      }
      cRun = cEnd;
    } else {
      cRun++;
    }
  }

  const openings = Array.isArray(wall.openings) ? wall.openings : [];
  const posArr = [];
  const idxArr = [];
  const flip = polySign < 0;
  const nz = flip ? -1 : 1;

  for (let r = 0; r < rows; r++) {
    const y0 = r * cellS;
    const y1 = Math.min(wallH, (r + 1) * cellS);
    if (y1 - y0 < 1e-4) continue;
    const cy = (y0 + y1) * 0.5;
    for (let c = 0; c < cols; c++) {
      const u0 = c * cellS;
      const u1 = Math.min(len, (c + 1) * cellS);
      if (u1 - u0 < 1e-4) continue;
      const cu = (u0 + u1) * 0.5;
      let isOpening = openings.some(o =>
        cu >= o.offset && cu <= o.offset + o.width && cy >= o.bottom && cy <= o.bottom + o.height
      );
      if (!isOpening && Array.isArray(chunks) && chunks.length) {
        const maxAdjBehindRow = Math.max(
          colTopBehindRow[c],
          c > 0 ? colTopBehindRow[c - 1] : -1,
          c + 1 < cols ? colTopBehindRow[c + 1] : -1
        );
        if ((maxAdjBehindRow >= 0 && r <= Math.min(rows - 1, maxAdjBehindRow + 1)) || colEmptyCut[c] === 1) {
          isOpening = true;
        }
      }
      if (isOpening) continue;
      const vBase = posArr.length / 3;
      posArr.push(u0, y0, 0, u1, y0, 0, u1, y1, 0, u0, y1, 0);
      if (flip) idxArr.push(vBase, vBase + 2, vBase + 1, vBase, vBase + 3, vBase + 2);
      else idxArr.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
    }
  }

  const normArr = new Array(posArr.length).fill(0);
  for (let i = 2; i < normArr.length; i += 3) normArr[i] = nz;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normArr, 3));
  geo.setIndex(idxArr);
  return geo;
}

function buildWallGeometry(wall, flip) {
  const length = distance(wall.start, wall.end);
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.lineTo(length, 0);
  shape.lineTo(length, wall.height);
  shape.lineTo(0, wall.height);
  shape.closePath();
  wall.openings.forEach(o => {
    const hole = new THREE.Path();
    hole.moveTo(o.offset, o.bottom);
    hole.lineTo(o.offset, o.bottom + o.height);
    hole.lineTo(o.offset + o.width, o.bottom + o.height);
    hole.lineTo(o.offset + o.width, o.bottom);
    hole.closePath();
    shape.holes.push(hole);
  });
  const geo = new THREE.ShapeGeometry(shape);
  if (flip && geo.index) {
    const idx = geo.index;
    for (let i = 0; i < idx.count; i += 3) {
      const a = idx.getX(i);
      idx.setX(i, idx.getX(i + 2));
      idx.setX(i + 2, a);
    }
    geo.computeVertexNormals();
  }
  return geo;
}

function buildFurnitureGroup(item, isSelected) {
  const group = new THREE.Group();
  group.position.set(item.position.x, item.position.y, item.position.z);
  group.rotation.set(0, item.rotation, 0);
  group.userData = {
    selectId: item.id,
    isObject: true
  };
  const {
    width: w,
    height: h,
    depth: d
  } = item.dimensions;
  const baseColor = new THREE.Color(item.color || '#ad8563');
  const darkColor = baseColor.clone().multiplyScalar(0.76);
  const mainMat = new THREE.MeshStandardMaterial({
    color: baseColor,
    roughness: 0.82,
    metalness: 0.04
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: darkColor,
    roughness: 0.72,
    metalness: 0.08
  });
  const lowerName = item.name.toLowerCase();
  const addPart = (geo, mat, x, y, z) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.userData = {
      selectId: item.id,
      isObject: true
    };
    group.add(mesh);
  };
  if (lowerName.includes('sofa')) {
    // Base + seat + backrest + 2 armrests
    addPart(new THREE.BoxGeometry(w, h * 0.46, d), mainMat, 0, h * 0.23, 0);
    addPart(new THREE.BoxGeometry(w, h * 0.54, d * 0.24), trimMat, 0, h * 0.73, -d * 0.38);
    addPart(new THREE.BoxGeometry(w * 0.1, h * 0.3, d * 0.85), trimMat, -w * 0.45, h * 0.58, d * 0.05);
    addPart(new THREE.BoxGeometry(w * 0.1, h * 0.3, d * 0.85), trimMat, w * 0.45, h * 0.58, d * 0.05);
  } else if (lowerName.includes('table') || lowerName.includes('workbench')) {
    const topThick = Math.min(0.06, h * 0.14);
    const legH = h - topThick;
    const legW = Math.min(0.06, w * 0.08, d * 0.1);
    addPart(new THREE.BoxGeometry(w, topThick, d), mainMat, 0, h - topThick / 2, 0);
    const ox = w / 2 - legW;
    const oz = d / 2 - legW;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        addPart(new THREE.BoxGeometry(legW, legH, legW), trimMat, sx * ox, legH / 2, sz * oz);
      }
    }
  } else if (lowerName.includes('rack') || lowerName.includes('shelv')) {
    const post = 0.04;
    const ox = w / 2 - post / 2;
    const oz = d / 2 - post / 2;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        addPart(new THREE.BoxGeometry(post, h, post), trimMat, sx * ox, h / 2, sz * oz);
      }
    }
    for (let s = 0; s < 5; s++) {
      const y = 0.08 + s * (h - 0.12) / 4;
      addPart(new THREE.BoxGeometry(w, 0.03, d), mainMat, 0, y, 0);
    }
  } else {
    // Cabinet / sideboard / generic fixture
    addPart(new THREE.BoxGeometry(w, h * 0.92, d), mainMat, 0, h * 0.54, 0);
    addPart(new THREE.BoxGeometry(w * 0.92, h * 0.08, d * 0.9), trimMat, 0, h * 0.04, 0);
  }
  if (isSelected) {
    const pad = new THREE.Mesh(new THREE.PlaneGeometry(w + 0.14, d + 0.14), new THREE.MeshBasicMaterial({
      color: '#e96b32',
      transparent: true,
      opacity: 0.36,
      side: THREE.DoubleSide
    }));
    pad.rotation.x = -Math.PI / 2;
    pad.position.y = 0.015;
    group.add(pad);
  }
  return group;
}

function buildCapturedScanMeshGroup(capturedMesh) {
  const count = Math.min(capturedMesh.length, 1500);
  const positions = new Float32Array(count * 4 * 3);
  const colors = new Float32Array(count * 4 * 3);
  const indices = new Uint16Array(count * 6);
  const half = 0.068;
  const nudge = 0.015;

  for (let i = 0; i < count; i++) {
    const [px, py, pz, rnx, rny, rnz, cr, cg, cb] = capturedMesh[i];
    const nLen = Math.hypot(rnx, rny, rnz) || 1;
    const nx = rnx / nLen;
    const ny = rny / nLen;
    const nz = rnz / nLen;

    const rx = Math.abs(ny) < 0.9 ? 0 : 1;
    const ry = Math.abs(ny) < 0.9 ? 1 : 0;
    const rz = 0;

    // t1 = normalize(cross(ref, n))
    let t1x = ry * nz - rz * ny;
    let t1y = rz * nx - rx * nz;
    let t1z = rx * ny - ry * nx;
    const t1Len = Math.hypot(t1x, t1y, t1z) || 1;
    t1x /= t1Len;
    t1y /= t1Len;
    t1z /= t1Len;

    // t2 = normalize(cross(n, t1))
    let t2x = ny * t1z - nz * t1y;
    let t2y = nz * t1x - nx * t1z;
    let t2z = nx * t1y - ny * t1x;
    const t2Len = Math.hypot(t2x, t2y, t2z) || 1;
    t2x /= t2Len;
    t2y /= t2Len;
    t2z /= t2Len;

    const cx = px + nx * nudge;
    const cy = py + ny * nudge;
    const cz = pz + nz * nudge;
    const corners = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1]
    ];

    for (let k = 0; k < 4; k++) {
      const [sx, sy] = corners[k];
      const vOff = (i * 4 + k) * 3;
      positions[vOff] = cx + (sx * t1x + sy * t2x) * half;
      positions[vOff + 1] = cy + (sx * t1y + sy * t2y) * half;
      positions[vOff + 2] = cz + (sx * t1z + sy * t2z) * half;
      colors[vOff] = cr;
      colors[vOff + 1] = cg;
      colors[vOff + 2] = cb;
    }

    const base = i * 4;
    const iOff = i * 6;
    indices[iOff] = base;
    indices[iOff + 1] = base + 1;
    indices[iOff + 2] = base + 2;
    indices[iOff + 3] = base;
    indices[iOff + 4] = base + 2;
    indices[iOff + 5] = base + 3;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  const mat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.DoubleSide
  });
  return new THREE.Mesh(geo, mat);
}

/** Marks, for each chunk, the triangles that belong to a separate scanned object. */
function buildScanCutout(chunks, partLists) {
  const hidden = chunks.map(() => null);
  for (const parts of partLists) {
    for (const part of parts) {
      const chunk = chunks[part.chunk];
      if (!chunk) continue;
      if (!hidden[part.chunk]) hidden[part.chunk] = new Uint8Array(chunk.indices.length / 3);
      for (const t of part.triangles) hidden[part.chunk][t] = 1;
    }
  }
  return hidden;
}

/** Marks the triangles of `parts` in a cutout. */
function cutParts(chunks, cut, parts) {
  for (const part of parts || []) {
    if (!cut[part.chunk]) cut[part.chunk] = new Uint8Array(chunks[part.chunk].indices.length / 3);
    for (const t of part.triangles) cut[part.chunk][t] = 1;
  }
}

const outlineKey = polygon => polygon.map(p => `${p.x},${p.z}`).join(';');

/**
 * Finds the scanned floor (which triangles) and what takes it off the furniture, in steps, once per loaded scan, piece
 * cut and room outline: kept in `cacheRef`. All of the scan is read for it, and drawn a few times.
 */
function* scanFloorSteps(cacheRef, renderer, assets, scanObjects, polygon) {
  const { chunks } = assets;
  const source = scanObjects?.source || '';
  const polyKey = outlineKey(polygon);
  let cached = cacheRef.current;
  if (!cached || cached.assets !== assets || cached.source !== source || cached.polyKey !== polyKey) {
    const excluded = scanObjects ? trianglesOf(chunks, [...scanObjects.triangles.values(), ...(scanObjects.loose ? scanObjects.loose.values() : []), ...(scanObjects.extra ? scanObjects.extra.values() : [])]) : [];
    const found = yield* findScanFloorSteps(chunks, polygon, excluded);
    disposeScanFloor(cacheRef.current);
    cached = { assets, source, polyKey, excluded, found, light: undefined, mirror: undefined, cut: undefined, exposure: scanExposure(chunks), lay: floorLay(polygon) };
    cacheRef.current = cached;
    yield;
  }
  // a mat, a blanket or clothes lying flat stay; only floor-coloured bits go (first: the floor's light is without them)
  if (!cached.found.colourChecked && renderer) {
    try {
      yield* keepFloorLikePieceFloorSteps(renderer, chunks, cached.found, polygon);
    } catch {
      cached.found.colourChecked = true;
    }
    yield;
  }
  if (cached.cut === undefined && renderer) {
    try {
      cached.cut = yield* buildFloorCutSteps(renderer, chunks, cached.found, polygon);
    } catch {
      cached.cut = null;
    }
  }
  return cached;
}

/** The light a new floor lies in and what it mirrors, in steps, once per scanned floor (`cached`, scanFloorSteps'). */
function* floorLightSteps(cached, renderer, chunks, polygon, ceilingHeight) {
  if (!renderer) return;
  const { found } = cached;
  if (cached.light === undefined) {
    try {
      cached.light = buildFloorLightMap(renderer, chunks, found.floor, polygon);
    } catch {
      cached.light = null;
    }
    yield;
  }
  if (cached.mirror === undefined) {
    try {
      cached.mirror = buildRoomMirror(renderer, chunks, roomOnly(chunks, [found.floor, cached.excluded]), polygon, found.typical, ceilingHeight);
    } catch {
      cached.mirror = null;
    }
    yield;
  }
}

/** What the first new floor would wait for: its light, and the ways it and the scan over it are drawn made ready on the graphics side. */
function* newFloorAhead({ scanFloorRef, builtScanRef, rendererRef, sceneRef, perspCamRef }, assets, room) {
  const cached = scanFloorRef.current;
  if (cached?.assets !== assets) return;
  yield* floorLightSteps(cached, rendererRef.current, assets.chunks, room.floorPolygon, room.ceilingHeight);
  const [scan] = builtScanRef.current?.materials || [];
  if (cached.warm || !scan) return;
  const picture = new THREE.Texture();
  cached.warm = [createScanFloorMaterial(room.floorMaterial, { diff: picture, normal: picture, roughness: picture }, 'wood', cached.light, cached.exposure, cached)];
  if (cached.cut) cached.warm.push(withoutOldFloor(scan, cached.cut), cutOldFloor(withoutOldFloor(scan), cached.cut, undefined, undefined, true));
  const geometry = new THREE.PlaneGeometry();
  for (const material of cached.warm) {
    rendererRef.current.compile(new THREE.Mesh(geometry, material), perspCamRef.current, sceneRef.current);
    yield;
  }
}

/** The scanned floor as above and, for a new floor in the photo room, its light and the photos' brightness. */
function scanFloorFor(cacheRef, renderer, assets, scanObjects, polygon, ceilingHeight, leftIds, laid) {
  if (!assets) return null;
  const cached = finish(scanFloorSteps(cacheRef, renderer, assets, scanObjects, polygon));
  if (!laid) return cached;
  const { found } = cached;
  finish(floorLightSteps(cached, renderer, assets.chunks, polygon, ceilingHeight));
  // the shade round the furniture that still stands where it was scanned
  const shadeKey = `${leftIds.join(',')}|${!!found.colourChecked}`;
  if (cached.shadeKey !== shadeKey) {
    cached.shade?.texture.dispose();
    const gone = scanObjects ? trianglesOf(assets.chunks, leftIds.flatMap(id => [scanObjects.triangles.get(id), scanObjects.loose?.get(id)])) : [];
    cached.shade = buildFloorShade(assets.chunks, [found.floor, found.pieceFloor, gone], polygon, found.typical);
    cached.shadeKey = shadeKey;
  }
  return cached;
}

function disposeScanFloor(cached) {
  for (const made of [cached?.light, cached?.mirror, cached?.shade, cached?.cut]) made?.texture.dispose();
  for (const material of cached?.warm || []) material.dispose();
}

/** The pieces that no longer stand where they were scanned (moved, stored or removed). */
function leftPieceIds(scanObjects, placed) {
  return scanObjects.objects.map(piece => piece.scanSourceId).filter(id => !placed.some(item => item.kind === 'scanned' && item.scanSourceId === id && !isMovedFromScan(item)));
}

/** Time a frame in which nothing moves may spend on work done ahead (ms). */
const AHEAD_MS = 10;
/**
 * Work done ahead (`ahead`: generators by name, in their order), so that touching or letting go of a piece does not wait
 * for it: goes on for about AHEAD_MS, or with `name` that one to its end.
 */
function workAhead(ahead, name) {
  const until = Date.now() + AHEAD_MS;
  for (const [key, steps] of Object.entries(ahead || {})) {
    if (!steps || (name && key !== name)) continue;
    try {
      while (name || Date.now() < until) {
        if (steps.next().done) {
          ahead[key] = null;
          break;
        }
      }
    } catch {
      ahead[key] = null; // (it is worked out when it is asked for)
    }
    if (ahead[key]) return;
  }
}

/**
 * What this room's walls are painted from (see core/wallPaint.js), once per loaded room and outline: worked out ahead,
 * or when the first wall is painted.
 */
function* wallPaintAhead(map, { wallPaintRef, rendererRef, builtScanRef, builtPatchesRef, dirtyUntilRef }, polygon, height, scanObjects, openings) {
  map.frames = wallFrames(polygon);
  setWallPaint(wallPaintRef.current, map.frames, height, null);
  const { chunks, crisp } = map.assets;
  map.paint = null;
  try {
    // (the walls as scanned: with the inner ones the room's outline does not have)
    if (scanObjects) yield* wallsAhead(scanObjects, chunks);
    const frames = wallFrames(scanObjects?.outline || polygon, polygon);
    const scan = builtScanRef.current.group.children.map((mesh, i) => ({ geometry: mesh.geometry, texture: chunks[i].texture }));
    const patches = (builtPatchesRef.current?.pages || []).map(({ mesh }) => ({ geometry: mesh.geometry, texture: mesh.material.uniforms.uMap.value }));
    const flat = builtPatchesRef.current?.flat;
    const sheets = flat && { geometry: flat.userData.asScan, texture: flat.material.uniforms.uMap.value, uniforms: wallPaintRef.current };
    map.paint = yield* wallPaintSteps(rendererRef.current, scan, patches, frames, height, openings, crisp, sheets);
    map.frames = frames;
  } catch (err) {
    console.warn('The walls stay unpainted', err);
    map.failed = String(err?.message || err).slice(0, 160);
  }
  setWallPaint(wallPaintRef.current, map.frames, height, map.paint);
  dirtyUntilRef.current = Math.max(dirtyUntilRef.current, Date.now() + 500);
}

/**
 * The light on the walls (core/wallGlow.js) once they can be painted, as the furniture stands (`places`: glowPlaces): again
 * whenever a piece was put down elsewhere.
 */
function* wallLightAhead(map, { rendererRef, dirtyUntilRef }, height, scanObjects, places) {
  const key = JSON.stringify([...places]);
  if (!map.paint || (map.litKey === key && map.litOf === scanObjects)) return;
  try {
    if (!map.room || map.litOf !== scanObjects) {
      map.room = yield* roomForGlow(rendererRef.current, map.assets.chunks.map(chunk => ({ ...chunk, textures: [chunk.texture] })), scanObjects, map.paint, map.frames, height);
      map.litOf = scanObjects;
    }
    yield* wallGlowSteps(map.paint, map.room, map.frames, height, places);
  } catch (err) {
    console.warn('The walls keep their light', err);
  }
  map.litKey = key;
  dirtyUntilRef.current = Math.max(dirtyUntilRef.current, Date.now() + 500);
}

/** Why the graphics side cannot draw `mesh`, or '' (three.js does not look, in a finished app). */
function undrawable(renderer, mesh) {
  const program = mesh && renderer.properties.get(mesh.material).currentProgram?.program;
  const gl = renderer.getContext();
  if (!program || gl.getProgramParameter(program, gl.LINK_STATUS)) return '';
  return `graphics: ${gl.getProgramInfoLog(program) || 'no reason given'}`.slice(0, 160);
}

function dropWallMap(map) {
  map?.paint?.texture.dispose();
  map?.paint?.smudges?.dispose();
  map?.paint?.old.dispose();
}

/** The walls a dragged piece stops at: read off the whole scan, once. */
function* wallsAhead(scanObjects, chunks) {
  if (!scanObjects.outline && scanObjects.polygon?.length) {
    const outline = yield* dragOutlineSteps(scanObjects.polygon, chunks, scanObjects);
    scanObjects.outline ||= outline;
  }
}

/** What each piece needs to be touched, and once it stands away from its spot. */
function* piecesAhead({ builtPiecesRef, scanFloorRef, rendererRef, sceneRef, perspCamRef }, assets, scanObjects, placed) {
  const { chunks } = assets;
  const floor = scanFloorRef.current?.assets === assets ? scanFloorRef.current : null;
  // (what was moved is likely to be moved again: first)
  for (const item of [...placed].sort((a, b) => isMovedFromScan(b) - isMovedFromScan(a))) {
    const group = item.kind === 'scanned' ? builtPiecesRef.current.get(item.id)?.group : null;
    if (!group) continue;
    yield* outlineOfPieceSteps(group, item);
    yield;
    const rebuilt = scanObjects.solid ? assets.stage2?.pieces?.get(item.scanSourceId) : null;
    if (!floor?.cut || item.dimensions.height < PIECE_LOW_M) continue;
    if (rebuilt?.length) {
      const { geometries, floorCut } = modelOffFloor(item, rebuilt, { chunks, found: floor.found });
      yield;
      if (!floor.cut.warm && rebuilt[0].texture) {
        // (and the way such a piece is drawn is made ready on the graphics side: it stays so while a material uses it)
        const warm = cutOldFloor(stage2Material(rebuilt[0].texture, THREE.DoubleSide, rebuilt[0].packed), floor.cut, floorCut.toScan);
        floor.cut.warm = warm;
        floor.cut.texture.addEventListener('dispose', () => warm.dispose());
        rendererRef.current.compile(new THREE.Mesh(geometries[0], warm), perspCamRef.current, sceneRef.current);
        yield;
      }
    }
    yield* pieceFloorOddsSteps(rendererRef.current, chunks, floor.cut, item.scanSourceId, item.dimensions.height, trianglesOf(chunks, [scanObjects.triangles.get(item.scanSourceId)]));
    yield;
  }
}

/** A new cut of the photo room (`pending`: { built, key, steps, floorCut }), a step for each frame. True once it is in. */
function workOnCut(pending) {
  const { done, value } = pending.steps.next();
  if (!done) return false;
  cutScanGroup(pending.built, pending.key, value, pending.floorCut);
  return true;
}

// Crisp furniture turned off by hand (the ⋯ menu), for a phone it runs slowly on: kept on the phone
const CRISP_OFF_KEY = 'scanspace.crisp-furniture-off';
/** Time a frame may spend on sorting the crisp furniture (ms). */
const CRISP_SORT_MS = 5;

/** The photo room and its patches as they are now, for the cover the crisp furniture hides behind. */
function stillParts(scan, patches) {
  const part = (geometry, count) => ({ positions: geometry.attributes.position.array, indices: geometry.index.array, count, version: geometry.index.version });
  return [
    ...(scan ? scan.geometries : []).map(geometry => part(geometry, Math.min(geometry.index.count, geometry.drawRange.count))),
    ...(patches ? patches.pages : []).map(({ mesh, solid }) => part(mesh.geometry, solid))
  ];
}

function disposePatches({ pages, sheet, flat }) {
  // (their pictures belong to the loaded room)
  for (const mesh of [sheet, ...(flat ? [flat] : []), ...pages.map(page => page.mesh)]) {
    mesh.geometry.dispose();
    mesh.material.dispose();
    mesh.userData.cover?.dispose();
  }
}

/** The crisp furniture's layer of a loaded room, made once; null without one or on a phone that cannot draw it. */
function crispLayerOf(assets, renderer, paint) {
  if (!assets?.crisp || !renderer) return null;
  if (assets.crispLayer === undefined) {
    let layer = null;
    try {
      layer = createPackedLayer(assets.crisp, paint && { uniforms: paint, glsl: WALL_BIT_GLSL });
      if (!layer.works(renderer)) {
        layer.dispose();
        layer = null;
      }
    } catch {
      layer = null;
    }
    assets.crispLayer = layer;
  }
  return assets.crispLayer;
}

/**
 * Before each frame: the crisp pieces where their groups stand (also while one is dragged), and their solid models away
 * once the crisp ones are ready. Only in Walk: nobody took photos from outside and above. True: draw again.
 */
const crispPlace = new THREE.Matrix4();
function updateCrisp(layer, roomGroup, camera, on) {
  const standing = new Set();
  const shown = on && layer.ready;
  for (const outer of roomGroup.children) {
    const n = outer.userData?.crisp;
    if (n === undefined) continue;
    const [inner] = outer.children;
    outer.updateMatrix();
    inner.updateMatrix();
    inner.visible = !shown;
    standing.add(n);
    layer.place(n, crispPlace.multiplyMatrices(outer.matrix, inner.matrix));
  }
  layer.ids.forEach((_, n) => {
    if (!standing.has(n)) layer.place(n, null);
  });
  const change = layer.mesh.visible !== (shown && standing.size > 0);
  layer.mesh.visible = shown && standing.size > 0;
  return (on && standing.size > 0 && layer.update(camera, CRISP_SORT_MS)) || change;
}

/** Two per-chunk triangle cutouts (arrays of 0/1, or null) as one. */
function mergeCutouts(a, b) {
  return a.map((cut, ci) => {
    const more = b[ci];
    if (!more) return cut;
    if (!cut) return more;
    const out = new Uint8Array(cut.length);
    for (let t = 0; t < cut.length; t++) out[t] = cut[t] || more[t] ? 1 : 0;
    return out;
  });
}

function pickTriangles(indices, triangles) {
  const out = new Uint16Array(triangles.length * 3);
  triangles.forEach((t, n) => {
    out[n * 3] = indices[t * 3];
    out[n * 3 + 1] = indices[t * 3 + 1];
    out[n * 3 + 2] = indices[t * 3 + 2];
  });
  return out;
}

/** Soft shadow on the floor under a moved scanned piece (in its group, so it follows the piece). */
function buildContactShadow(item) {
  const { width, depth } = item.dimensions;
  const tex = new THREE.DataTexture(contactShadowPixels(64, width, depth), 64, 64, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  const mat = new THREE.MeshBasicMaterial({ color: '#000000', alphaMap: tex, transparent: true, depthWrite: false });
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(width + 2 * CONTACT_SHADOW_MARGIN, depth + 2 * CONTACT_SHADOW_MARGIN), mat);
  plane.rotation.order = 'YXZ';
  plane.rotation.set(-Math.PI / 2, item.scanOrigin.rotation, 0);
  plane.position.y = 0.006;
  plane.renderOrder = 2;
  plane.userData.isShadow = true;
  return plane;
}

/** The cloud's model of a piece as it stands on a new floor or away from its spot: without the old floor it was made with
 * (its flat base, and floor the scan raised into the piece's foot). { geometries, floorCut } */
function modelOffFloor(item, rebuilt, scanFloor) {
  let baseY = Infinity;
  for (const part of rebuilt) {
    if (!part.geometry.boundingBox) part.geometry.computeBoundingBox();
    baseY = Math.min(baseY, part.geometry.boundingBox.min.y);
    giveBall(part.geometry);
  }
  const frame = modelFrame(item);
  frame.updateMatrix();
  const floorCut = { toScan: frame.matrix.clone(), topAt: scanFloorTop(scanFloor.chunks, scanFloor.found), ground: scanFloor.found.height, low: item.dimensions.height < STAND_TALL };
  return { geometries: rebuilt.map(part => (Number.isFinite(baseY) ? withoutFloorBase(part.geometry, baseY, floorCut) : part.geometry)), floorCut };
}

/** Where a piece's model stood in the scan: it is in the piece's own frame at true size. */
function modelFrame(item) {
  const frame = new THREE.Group();
  frame.rotation.y = item.scanOrigin.rotation;
  frame.position.set(item.scanOrigin.x, 0, item.scanOrigin.z);
  return frame;
}

function placeScannedObject(outer, item) {
  outer.position.set(item.position.x, item.position.y, item.position.z);
  outer.rotation.set(0, item.rotation - item.scanOrigin.rotation, 0);
}

/** The orange box round the piece that is picked. */
function markPicked(outer, item, isSelected) {
  const { picked } = outer.userData;
  if (!!picked === isSelected) return;
  if (picked) {
    outer.remove(picked);
    disposeObject3D(picked);
    outer.userData.picked = null;
    return;
  }
  const { width, height, depth } = item.dimensions;
  const box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(width, height, depth)), new THREE.LineBasicMaterial({
    color: '#ff8a1f'
  }));
  box.position.y = height / 2;
  box.rotation.y = item.scanOrigin.rotation;
  outer.add(box);
  outer.userData.picked = box;
}

function buildScannedObjectGroup(item, parts, chunkGeometries, chunkMaterials, rebuilt = null, extra = null, floorBits = null, scanFloor = null) {
  const outer = new RigidGroup();
  outer.userData = {
    selectId: item.id,
    isObject: true
  };
  const inner = new THREE.Group();
  inner.position.set(-item.scanOrigin.x, 0, -item.scanOrigin.z);
  outer.add(inner);
  // The cloud's solid model of the piece (only given with the cloud's own piece list, which checked that it looks
  // like its scan) is shown in place and when moved alike: moving a piece never changes how it looks. The scanned
  // parts the model lost (thin bars, a top board) are drawn with it
  const useRebuilt = !!rebuilt?.length;
  if (useRebuilt) {
    const frame = modelFrame(item);
    const off = floorBits && scanFloor ? modelOffFloor(item, rebuilt, scanFloor) : null;
    rebuilt.forEach((part, i) => {
      const material = stage2Material(part.texture, THREE.DoubleSide, part.packed);
      if (off && scanFloor.cut) cutOldFloor(material, scanFloor.cut, off.floorCut.toScan, scanFloor.odds);
      const mesh = new THREE.Mesh(off ? off.geometries[i] : giveBall(part.geometry), material);
      mesh.userData = { selectId: item.id, sharedGeometry: true };
      frame.add(mesh);
    });
    inner.add(frame);
  }
  outer.userData.scanned = [];
  for (const part of useRebuilt ? extra || [] : parts) {
    const source = chunkGeometries[part.chunk];
    const mat = chunkMaterials[part.chunk];
    if (!source || !mat) continue;
    const geo = new THREE.BufferGeometry();
    for (const name of Object.keys(source.attributes)) {
      geo.setAttribute(name, source.attributes[name]);
    }
    // with a new floor, the bits of old floor round the piece's foot go (a rug or blanket keeps all of itself)
    const cut = floorBits?.[part.chunk];
    const tris = cut ? Array.from(part.triangles).filter(t => !cut[t]) : part.triangles;
    if (!tris.length) continue;
    geo.setIndex(new THREE.BufferAttribute(pickTriangles(source.userData.allIndices, tris), 1));
    geo.boundingSphere = source.boundingSphere;
    const material = withoutOldFloor(mat, floorBits ? scanFloor?.cut : null, scanFloor?.odds);
    material.uniforms.uShowPaint = { value: 0 }; // (a shelf's back lies as flat on the wall as the wall)
    const mesh = new THREE.Mesh(geo, material);
    mesh.userData = {
      selectId: item.id
    };
    inner.add(mesh);
    outer.userData.scanned.push(mesh);
  }
  // (no made-up back once moved: the piece looks as it did in its place)
  if (isMovedFromScan(item)) outer.add(buildContactShadow(item));
  return outer;
}

/** A piece's outline on the floor, in its own frame, from what is drawn of it: kept with its group. */
const outlineOfPiece = (outer, item) => finish(outlineOfPieceSteps(outer, item));

function* outlineOfPieceSteps(outer, item) {
  if (outer?.userData.outline) return outer.userData.outline;
  let P = [];
  if (outer) {
    outer.updateMatrixWorld(true);
    const back = outer.matrixWorld.clone().invert();
    const drawn = [];
    outer.traverse(m => {
      if (m.isMesh && !m.userData?.isShadow && m.geometry?.attributes?.position) drawn.push([m.geometry, back.clone().multiply(m.matrixWorld).elements]);
    });
    let most = 3000;
    for (const [geometry, e] of drawn) {
      const at = geometry.attributes.position.array;
      const idx = geometry.index ? geometry.index.array : null;
      const n = idx ? idx.length : at.length / 3;
      const step = Math.max(1, Math.floor(n / 6000));
      const had = new Uint8Array(at.length / 3); // (a corner is in some six triangles)
      for (let i = 0; i < n; i += step) {
        const v = idx ? idx[i] : i;
        const k = v * 3;
        if (k >= at.length || had[v]) continue;
        had[v] = 1;
        P.push([e[0] * at[k] + e[4] * at[k + 1] + e[8] * at[k + 2] + e[12], e[2] * at[k] + e[6] * at[k + 1] + e[10] * at[k + 2] + e[14]]);
      }
      if (P.length > most) {
        P = outermost(P);
        most = P.length + 3000;
        yield;
      }
    }
  }
  const outline = outlineOf(P, item);
  if (outer) outer.userData.outline = outline;
  return outline;
}

// The cloud's second-stage meshes, drawn like the scan: the photo's own values, unlit. Vertex colours in .glb files
// are linear, so they go back to display values. Geometry and textures belong to the loaded assets (shared).
// `packed`: its picture lies on a big one, among others (see stage2Atlas)
function stage2Material(texture, side, packed = false) {
  const mat = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: texture } },
    vertexShader: texture
      ? `varying vec2 vUv; ${packed ? 'attribute vec4 aRect; varying vec4 vRect;' : ''} void main() { vUv = uv; ${packed ? 'vRect = aRect;' : ''} gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`
      : 'attribute vec4 color; varying vec3 vCol; void main() { vCol = color.rgb; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: texture
      ? `precision highp float; uniform sampler2D uMap; varying vec2 vUv; ${packed ? 'varying vec4 vRect;' : ''} void main() { gl_FragColor = vec4(texture2D(uMap, ${packed ? 'clamp(vUv, vRect.xy, vRect.zw)' : 'vUv'}).rgb, 1.0); }`
      : 'precision highp float; varying vec3 vCol; void main() { vec3 c = clamp(vCol, 0.0, 1.0); gl_FragColor = vec4(mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)), 1.0); }',
    side
  });
  mat.userData = { sharedMap: true };
  return mat;
}

/**
 * The second stage's ghost triangles of each piece (wall and floor that go with a moved piece's spot: its shadow, wall
 * coloured from photos with the piece in front) as cutout parts, and as 'crisp' the scraps that would stick out of crisp
 * furniture. They come as [chunk, a, b, c] (vertex numbers), matched here against the chunks as loaded (their torn
 * fringe trimmed, so triangle numbers differ from the file's). Once per loaded room.
 */
function ghostParts(assets) {
  if (assets.ghostParts) return assets.ghostParts;
  const { chunks } = assets;
  const lookups = new Map();
  const number = (a, b, d) => (a * 65536 + b) * 65536 + d;
  const lookup = c => {
    if (!lookups.has(c)) {
      const m = new Map();
      const I = chunks[c].indices;
      for (let t = 0; t < I.length / 3; t++) m.set(number(I[t * 3], I[t * 3 + 1], I[t * 3 + 2]), t);
      lookups.set(c, m);
    }
    return lookups.get(c);
  };
  assets.ghostParts = new Map();
  for (const [id, list] of [...Object.entries(assets.stage2?.ghosts || {}), ['crisp', assets.crisp?.hide || []]]) {
    const by = new Map();
    for (const [c, a, b, d] of list) {
      if (!chunks[c]) continue;
      const t = lookup(c).get(number(a, b, d));
      if (t === undefined) continue;
      if (!by.has(c)) by.set(c, []);
      by.get(c).push(t);
    }
    if (by.size) assets.ghostParts.set(id, [...by].map(([chunk, l]) => ({ chunk, triangles: Uint32Array.from(l) })));
  }
  return assets.ghostParts;
}

/** A fill patch kept to the room's outline (worked out once per outline; shares the patch's own buffers). */
function patchGeometryInRoom(p, polygon, key) {
  if (p.inRoom?.key === key) return p.inRoom.geometry;
  const geo = p.geometry;
  const kept = geo.index ? patchInRoom(geo.attributes.position.array, geo.index.array, polygon, p.surface) : null;
  // (the floor's fill drawn out straight to the walls)
  const rim = p.surface === 'floor' && geo.index ? patchRimToWalls(geo.attributes.position.array, kept || geo.index.array, polygon) : null;
  let out = geo;
  if (kept || rim) {
    out = new THREE.BufferGeometry();
    for (const name of Object.keys(geo.attributes)) out.setAttribute(name, geo.attributes[name]);
    if (rim) out.setAttribute('position', new THREE.BufferAttribute(rim, 3));
    out.setIndex(kept || geo.index);
  }
  if (p.inRoom && p.inRoom.geometry !== geo) p.inRoom.geometry.dispose();
  p.inRoom = { key, geometry: out };
  return out;
}

/**
 * The cloud's patches: every hole in the scanned floor, walls and ceiling, and the spot each moved piece leaves
 * (with the marks it left there). They sit on the room's surfaces, behind anything the scan shows. With them the clean
 * flat ceiling and walls, which stand in for the patches there. Made once per loaded room; `showStage2Patches` puts up
 * those the room as it is now needs.
 */
function buildStage2Patches(stage2, paint) {
  const group = new RigidGroup();
  group.userData.kept = true;
  // a mesh for each picture (many patches share one: see stage2Atlas)
  const byPicture = new Map();
  for (const p of stage2.patches) {
    if (p.kind !== 'piece' && p.kind !== 'hole') continue;
    if (!byPicture.has(p.texture)) byPicture.set(p.texture, []);
    byPicture.get(p.texture).push(p);
  }
  const pages = [...byPicture].map(([texture, patches]) => {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: texture },
        ...paint,
        uShowPaint: { value: 1.0 },
        uMaxY: { value: 999.0 }
      },
      vertexShader: SURFACE_VERTEX_SHADER,
      fragmentShader: SURFACE_FRAGMENT_SHADER,
      // from outside the room (dollhouse view) a patch is not drawn, like the scanned surface around it
      side: THREE.FrontSide
    });
    mat.userData = { sharedMap: true };
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), mat);
    mesh.renderOrder = -5;
    mesh.frustumCulled = false; // (see showInView)
    group.add(mesh);
    return { patches, mesh, parts: [], shown: '', solid: 0 };
  });
  const sheet = createWallSheet(paint, { uShowPaint: { value: 1.0 }, uMaxY: { value: 999.0 } });
  group.add(sheet);
  const flat = stage2.flat && createFlatSheets(stage2.flat, paint, { uShowPaint: { value: 1.0 }, uMaxY: { value: 999.0 } });
  if (flat) group.add(flat);
  return { stage2, paint, group, pages, sheet, flat, key: null };
}

function showStage2Patches(built, room, leftIds, onTop, mode, floorCustomized, showPaint, maxY) {
  // pieces moved off their spot, put away in storage or deleted: their spots show the fill
  const moved = new Set(leftIds);
  const gone = (onTop || []).filter(thing => moved.has(thing.id));
  const key = (room.floorPolygon || []).map(v => v.x.toFixed(2) + ',' + v.z.toFixed(2)).join(';');
  for (const mesh of [built.sheet, built.flat]) {
    if (!mesh) continue;
    mesh.material.uniforms.uShowPaint.value = showPaint ? 1.0 : 0.0;
    mesh.material.uniforms.uMaxY.value = maxY;
  }
  // (where there is a clean flat surface, a patch of it hides nothing: those come last, after what does)
  const isFlat = part => part.own >= 0;
  for (const page of built.pages) {
    const { mesh } = page;
    if (built.key !== key) {
      let corners = 0;
      page.parts = page.patches.map(p => {
        const slot = p.surface.startsWith('wall') ? Number(p.surface.slice(4)) : -1;
        const part = { p, packed: p.packed, geometry: patchGeometryInRoom(p, room.floorPolygon, key), slot: Number.isFinite(slot) ? slot : -1, own: sheetUnder(p.geometry.attributes.position.array, p.geometry.index?.array || [], built.stage2.flat?.planes), from: corners };
        corners += part.geometry.attributes.position.count;
        return part;
      });
      mesh.geometry.dispose();
      mesh.geometry = giveBall(joinParts(page.parts, [['aSlot', part => part.slot], ['aOwn', part => part.own]]));
      page.shown = '';
    }
    mesh.material.uniforms.uShowPaint.value = showPaint ? 1.0 : 0.0;
    mesh.material.uniforms.uMaxY.value = maxY;
    // (a piece's wall fill shows while it stands there too: the wall swelling into it is cut away, the fill behind)
    const isShown = ({ p }) => !((p.surface.startsWith('stand') && gone.some(thing => fillOnTop(thing, p.geometry.attributes.position.array))) || (p.kind === 'piece' && !moved.has(p.pieceId) && !p.surface.startsWith('wall')) || (p.surface === 'floor' && floorCustomized) || (p.surface === 'ceiling' && mode !== 'first'));
    const parts = page.parts.filter(isShown).sort((a, b) => isFlat(a) - isFlat(b));
    const shown = parts.map(part => part.from).join();
    if (page.shown !== shown || !shown) {
      const { index } = mesh.geometry;
      let at = 0;
      page.solid = 0;
      for (const part of parts) {
        for (const corner of part.geometry.index.array) index.array[at++] = corner + part.from;
        if (!isFlat(part)) page.solid = at;
      }
      index.needsUpdate = true;
      mesh.geometry.setDrawRange(0, at);
      page.shown = shown;
    }
    mesh.userData = {
      isBackingShell: true,
      sharedGeometry: true,
      none: !parts.length,
      // (what a touch on it picks)
      selectIdAt: corner => {
        const { p, slot } = page.parts.filter(part => part.from <= corner).pop();
        return p.surface === 'floor' ? 'floor' : room.walls[slot]?.id;
      }
    };
  }
  built.key = key;
}

/** The scan's photo sections, each a mesh. Built once per loaded room; `cutScanGroup` and `viewScanGroup` change it. */
function buildTexturedScanGroup(assets, paint, oldFloor) {
  const group = new RigidGroup();
  group.userData.kept = true;
  const materials = [];
  const geometries = [];
  const feather = !!assets.filledSurfaces?.length;
  for (const chunk of assets.chunks) {
    const geo = new THREE.BufferGeometry();
    const shape = chunkShape(chunk);
    geo.setAttribute('position', new THREE.BufferAttribute(chunk.positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(chunk.uvs, 2));
    geo.setAttribute('normal', new THREE.BufferAttribute(shape.normals, 3));
    geo.setAttribute('aVertGain', new THREE.BufferAttribute(chunk.vertGains, 3));
    geo.setAttribute('aFade', new THREE.BufferAttribute(new Float32Array(chunk.positions.length / 3).fill(1), 1));
    geo.setAttribute('aSheet', new THREE.BufferAttribute(chunk.sheet?.corners || new Float32Array(chunk.positions.length / 3), 1));
    // (a copy: the triangles that show stand first in it, and only those are drawn)
    geo.setIndex(new THREE.BufferAttribute(chunk.indices.slice(), 1));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(shape.x, shape.y, shape.z), shape.r);
    geo.userData.allIndices = chunk.indices;
    geometries.push(geo);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: {
          value: chunk.texture
        },
        ...paint,
        uShowPaint: {
          value: 1.0
        },
        uMaxY: {
          value: 999.0
        },
        uFeather: {
          value: feather ? 1.0 : 0.0
        }
      },
      vertexShader: SCAN_VERTEX_SHADER,
      fragmentShader: SCAN_FRAGMENT_SHADER,
      transparent: feather
    });
    if (oldFloor) cutOldFloor(mat, oldFloor, undefined, undefined, true);
    materials.push(mat);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 0;
    mesh.frustumCulled = false; // (see showInView)
    mesh.userData = {
      isScanKeyframe: true,
      wallIndices: chunk.wallIndices
    };
    group.add(mesh);
  }
  return { assets, paint, oldFloor, feather, group, materials, geometries, cut: assets.chunks.map(() => null), cutKey: null, cuts: new Map() };
}

/**
 * `hidden`: per chunk, triangles not drawn (pieces drawn on their own, spots they left). `floorCut`: the scanned floor
 * under a new floor, also not drawn, but still counted as there for the soft edges (what stood on the old floor keeps
 * its look instead of fading where it met it). What the clean flat ceiling and walls stand in for lies last in a
 * section's index and is not drawn; the paint's map reads it (`userData.whole`: up to there).
 */
function cutScanGroup(built, key, hidden, floorCut) {
  built.cutKey = key;
  const { chunks } = built.assets;
  const shown = (chunk, cut, flat) => {
    if (!cut && !flat) return { indices: chunk.indices, drawn: chunk.indices.length };
    const [kept, last] = [[], []];
    for (let t = 0; t < chunk.indices.length / 3; t++) if (!cut?.[t]) (flat?.[t] ? last : kept).push(t);
    for (const t of last) kept.push(t);
    const indices = pickTriangles(chunk.indices, kept);
    return { indices, drawn: indices.length - last.length * 3 };
  };
  if (built.feather) {
    scanEdgeFade(chunks.map((chunk, ci) => ({ positions: chunk.positions, indices: shown(chunk, hidden?.[ci]).indices, wallIndices: chunk.wallIndices }))).forEach((fade, ci) => {
      built.geometries[ci].attributes.aFade.array.set(fade);
      built.geometries[ci].attributes.aFade.needsUpdate = true;
    });
  }
  chunks.forEach((chunk, ci) => {
    const cut = mergeCutouts([hidden?.[ci] || null], [floorCut?.[ci] || null])[0];
    const had = built.cut[ci];
    const geo = built.geometries[ci];
    if (cut === had && geo.userData.whole !== undefined) return;
    built.cut[ci] = cut;
    if (cut && had) {
      let t = 0;
      while (t < cut.length && !cut[t] === !had[t]) t++;
      if (t === cut.length) return;
    }
    const { indices, drawn } = shown(chunk, cut, chunk.sheet?.triangles);
    geo.index.array.set(indices);
    geo.index.needsUpdate = true;
    geo.setDrawRange(0, drawn);
    geo.userData.whole = indices.length;
    built.group.children[ci].userData.none = !drawn;
  });
}

function viewScanGroup({ materials }, showPaint, doubleSided, maxY) {
  for (const mat of materials) {
    mat.side = doubleSided ? THREE.DoubleSide : THREE.FrontSide;
    mat.uniforms.uShowPaint.value = showPaint ? 1.0 : 0.0;
    mat.uniforms.uMaxY.value = maxY;
  }
}

/** Filled room surfaces (from the cloud) as flat textured walls, floor and ceiling just behind the scan. */
function addFilledSurfaces(group, planes, room, mode, floorCustomized) {
  const wallIds = room.walls.map(w => w.id);
  planes.forEach(p => {
    if (!p.texture) return;
    // Shown as the photo's own values, like the scan itself, so the two match at the seam
    const mat = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: p.texture } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'precision highp float; uniform sampler2D uMap; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(uMap, vUv).rgb, 1.0); }',
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const geo = new THREE.BufferGeometry();
    let selectId;
    if (p.kind === 'wall') {
      const [ax, az] = p.a;
      const [bx, bz] = p.b;
      const len = Math.hypot(bx - ax, bz - az) || 1;
      const dx = (bx - ax) / len;
      const dz = (bz - az) / len;
      // Just behind where the scanned wall really is, so the scan stays in front
      const back = p.offset - 0.03;
      const ox = -dz * p.inward * back;
      const oz = dx * p.inward * back;
      const h = room.ceilingHeight;
      geo.setAttribute('position', new THREE.Float32BufferAttribute([
        ax + ox, 0, az + oz, bx + ox, 0, bz + oz, bx + ox, h, bz + oz, ax + ox, h, az + oz], 3));
      // Textures load with flipY off: v runs down the photo
      const top = 1 - Math.min(1, h / p.h);
      geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, 1, 1, 1, top, 0, top], 2));
      geo.setIndex([0, 1, 2, 0, 2, 3]);
      selectId = wallIds[Number(p.name.slice(4))];
    } else {
      if (p.kind === 'floor' && floorCustomized) return;
      if (p.kind === 'ceiling' && mode !== 'first') return;
      const [mnx, mnz] = p.min;
      const [mxx, mxz] = p.max;
      const y = p.kind === 'floor' ? 0 : room.ceilingHeight;
      const pts = p.polygon;
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pts.flatMap(([x, z]) => [x, y, z]), 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(pts.flatMap(([x, z]) => [(x - mnx) / (mxx - mnx), 1 - (mxz - z) / (mxz - mnz)]), 2));
      const idx = [];
      for (let i = 1; i < pts.length - 1; i++) idx.push(0, i, i + 1);
      geo.setIndex(idx);
      if (p.kind === 'floor') selectId = 'floor';
    }
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = -10;
    mesh.userData = { isBackingShell: true, ...(selectId ? { selectId } : {}) };
    group.add(mesh);
  });
}

function buildWarmBackingWallResolver(walls) {
  const bright = [];
  for (const w of Array.isArray(walls) ? walls : []) {
    const hex = w?.material?.color;
    if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) continue;
    const [rb, gb, bb] = parseHexBytes(hex);
    const r = rb / 255;
    const g = gb / 255;
    const b = bb / 255;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (lum >= 0.48) bright.push({ r, g, b, lum });
  }
  bright.sort((a, b) => a.lum - b.lum);
  const med = bright.length ? bright[Math.floor(bright.length / 2)] : { r: 0.847, g: 0.824, b: 0.780 };
  return (hex) => {
    const hasValid = typeof hex === 'string' && /^#[0-9a-f]{6}$/i.test(hex);
    const [rb, gb, bb] = hasValid ? parseHexBytes(hex) : [216, 210, 199];
    let r = rb / 255;
    let g = gb / 255;
    let b = bb / 255;
    let lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (lum < 0.55) {
      r = r * 0.30 + med.r * 0.70;
      g = g * 0.30 + med.g * 0.70;
      b = b * 0.30 + med.b * 0.70;
      lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
    if (lum < 0.55) {
      const lift = (0.55 - lum) / Math.max(0.05, 1.0 - lum);
      r = r + (0.92 - r) * lift;
      g = g + (0.90 - g) * lift;
      b = b + (0.86 - b) * lift;
    }
    return new THREE.Color(r, g, b);
  };
}

function createSubtleFloorBackingTexture() {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  const baseR = 207;
  const baseG = 195;
  const baseB = 177;
  for (let y = 0; y < size; y++) {
    const seamY = y === 0 || y === 32;
    for (let x = 0; x < size; x++) {
      const seamX = x === 0 || x === 32;
      const hash = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
      const noise = ((hash - Math.floor(hash)) - 0.5) * 10;
      const wave = Math.sin(x * 0.22) * Math.cos(y * 0.22) * 4;
      const seamDelta = (seamX || seamY) ? -12 : 0;
      const off = (y * size + x) * 4;
      data[off] = Math.max(0, Math.min(255, Math.round(baseR + noise + wave + seamDelta)));
      data[off + 1] = Math.max(0, Math.min(255, Math.round(baseG + noise + wave + seamDelta)));
      data[off + 2] = Math.max(0, Math.min(255, Math.round(baseB + noise + wave + seamDelta)));
      data[off + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1 / 1.5, 1 / 1.5);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

const fittedOutlines = new WeakMap();
/** (kept per loaded scan: asked for with every change of the room, and it reads the whole scan) */
function computeFittedBackingPolygon(floorPolygon, chunks, ceilingHeight) {
  if (!Array.isArray(chunks) || !Array.isArray(floorPolygon)) return floorPolygon;
  const key = `${outlineKey(floorPolygon)}|${ceilingHeight}`;
  const had = fittedOutlines.get(chunks);
  if (had?.key === key) return had.same ? floorPolygon : had.fitted;
  const fitted = fitBackingPolygon(floorPolygon, chunks, ceilingHeight);
  fittedOutlines.set(chunks, { key, fitted, same: fitted === floorPolygon });
  return fitted;
}

function fitBackingPolygon(floorPolygon, chunks, ceilingHeight) {
  if (!Array.isArray(chunks) || !chunks.length || !Array.isArray(floorPolygon) || floorPolygon.length < 3) {
    return floorPolygon;
  }
  const n = floorPolygon.length;
  const origArea = signedArea(floorPolygon);
  if (Math.abs(origArea) < 0.25) return floorPolygon;
  const polySign = origArea >= 0 ? 1 : -1;
  const edgeDirs = [];
  const edgeNorms = [];
  const insets = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    const a = floorPolygon[i];
    const b = floorPolygon[(i + 1) % n];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.2) {
      edgeDirs.push({ x: 1, z: 0 });
      edgeNorms.push({ x: 0, z: 1 });
      continue;
    }
    const tx = dx / len;
    const tz = dz / len;
    const inX = polySign >= 0 ? -tz : tz;
    const inZ = polySign >= 0 ? tx : -tx;
    edgeDirs.push({ x: tx, z: tz });
    edgeNorms.push({ x: inX, z: inZ });
    const dists = [];
    for (const ch of chunks) {
      const pos = ch.positions;
      for (let k = 0; k < pos.length; k += 6) {
        const py = pos[k + 1];
        if (py < 0.65 || py > ceilingHeight - 0.45) continue;
        const px = pos[k];
        const pz = pos[k + 2];
        const proj = (px - a.x) * tx + (pz - a.z) * tz;
        if (proj < 0.2 || proj > len - 0.2) continue;
        const sd = (px - a.x) * inX + (pz - a.z) * inZ;
        if (sd > -0.25 && sd < 1.1) dists.push(sd);
      }
    }
    if (dists.length >= 40) {
      dists.sort((u, v) => u - v);
      const p05 = dists[Math.floor(0.05 * (dists.length - 1))];
      // Keep the backing just behind the scanned wall: inward if the outline is too wide, outward if it runs through it.
      if (p05 > 0.18) insets[i] = Math.min(p05 - 0.06, 0.85);
      else if (p05 < 0.06) insets[i] = Math.max(p05 - 0.06, -0.3);
    }
  }
  if (insets.every(v => v === 0)) return floorPolygon;
  const fitted = [];
  for (let i = 0; i < n; i++) {
    const iPrev = (i - 1 + n) % n;
    const p1 = {
      x: floorPolygon[iPrev].x + edgeNorms[iPrev].x * insets[iPrev],
      z: floorPolygon[iPrev].z + edgeNorms[iPrev].z * insets[iPrev]
    };
    const p2 = {
      x: floorPolygon[i].x + edgeNorms[i].x * insets[i],
      z: floorPolygon[i].z + edgeNorms[i].z * insets[i]
    };
    const d1 = edgeDirs[iPrev];
    const d2 = edgeDirs[i];
    const det = -d1.x * d2.z + d1.z * d2.x;
    if (Math.abs(det) > 0.15) {
      const rhsX = p2.x - p1.x;
      const rhsZ = p2.z - p1.z;
      const t = (-rhsX * d2.z + rhsZ * d2.x) / det;
      const ix = p1.x + d1.x * t;
      const iz = p1.z + d1.z * t;
      if (Math.hypot(ix - floorPolygon[i].x, iz - floorPolygon[i].z) <= 1.25) {
        fitted.push({ x: ix, z: iz });
        continue;
      }
    }
    fitted.push({
      x: floorPolygon[i].x + 0.5 * (edgeNorms[iPrev].x * insets[iPrev] + edgeNorms[i].x * insets[i]),
      z: floorPolygon[i].z + 0.5 * (edgeNorms[iPrev].z * insets[iPrev] + edgeNorms[i].z * insets[i])
    });
  }
  return signedArea(fitted) * polySign > 0.25 * Math.abs(origArea) ? fitted : floorPolygon;
}

function isPointWalkableInPoly(pt, poly, room, hideAutoSurfs, radius = 0.28) {
  const polygon = Array.isArray(poly) && poly.length >= 3 ? poly : room?.floorPolygon;
  if (!Array.isArray(polygon) || polygon.length < 3) return true;
  if (!inside(pt, polygon)) return false;
  for (let i = 0; i < polygon.length; i++) {
    if (segmentDistance(pt, polygon[i], polygon[(i + 1) % polygon.length]) < radius) {
      return false;
    }
  }
  if (!room || !Array.isArray(room.placedProducts)) return true;
  return !room.placedProducts.some(item => {
    if (hideAutoSurfs && !item.productId && String(item.id || '').startsWith('ar-surf-')) {
      return false;
    }
    const f = footprint(item);
    return (
      item.position.y < 1.7 &&
      item.position.y + item.dimensions.height > 0.15 &&
      (inside(pt, f) || f.some((a, i) => segmentDistance(pt, a, f[(i + 1) % 4]) < radius))
    );
  });
}

function clampWalkStep(curX, curZ, nextX, nextZ, poly, room, hideAutoSurfs, radius = 0.28) {
  if (isPointWalkableInPoly({ x: nextX, z: nextZ }, poly, room, hideAutoSurfs, radius)) {
    return { x: nextX, z: nextZ };
  }
  const polygon = Array.isArray(poly) && poly.length >= 3 ? poly : room?.floorPolygon;
  const dx = nextX - curX;
  const dz = nextZ - curZ;
  if (Array.isArray(polygon) && polygon.length >= 3 && (Math.abs(dx) > 1e-5 || Math.abs(dz) > 1e-5)) {
    let bestIdx = -1;
    let bestD = Infinity;
    const curPt = { x: curX, z: curZ };
    for (let i = 0; i < polygon.length; i++) {
      const d = segmentDistance(curPt, polygon[i], polygon[(i + 1) % polygon.length]);
      if (d < bestD) {
        bestD = d;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      const a = polygon[bestIdx];
      const b = polygon[(bestIdx + 1) % polygon.length];
      const ex = b.x - a.x;
      const ez = b.z - a.z;
      const len = Math.hypot(ex, ez);
      if (len > 1e-4) {
        const tx = ex / len;
        const tz = ez / len;
        const slide = dx * tx + dz * tz;
        const sx = curX + tx * slide;
        const sz = curZ + tz * slide;
        if (isPointWalkableInPoly({ x: sx, z: sz }, poly, room, hideAutoSurfs, radius)) {
          return { x: sx, z: sz };
        }
      }
    }
  }
  if (isPointWalkableInPoly({ x: nextX, z: curZ }, poly, room, hideAutoSurfs, radius)) {
    return { x: nextX, z: curZ };
  }
  if (isPointWalkableInPoly({ x: curX, z: nextZ }, poly, room, hideAutoSurfs, radius)) {
    return { x: curX, z: nextZ };
  }
  return { x: curX, z: curZ };
}

function findSafeInteriorPoint(poly, room, hideAutoSurfs, fallback) {
  const polygon = Array.isArray(poly) && poly.length >= 3 ? poly : room?.floorPolygon;
  if (!Array.isArray(polygon) || polygon.length < 3) return fallback;
  const centroid = {
    x: polygon.reduce((s, p) => s + p.x, 0) / polygon.length,
    z: polygon.reduce((s, p) => s + p.z, 0) / polygon.length
  };
  if (isPointWalkableInPoly(centroid, polygon, room, hideAutoSurfs, 0.30)) return centroid;
  const xs = polygon.map(p => p.x);
  const zs = polygon.map(p => p.z);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minZ = Math.min(...zs);
  const maxZ = Math.max(...zs);
  const step = Math.max(0.18, Math.max(maxX - minX, maxZ - minZ) / 48);
  let best = fallback;
  let bestDist = Infinity;
  for (let x = minX + 0.15; x < maxX; x += step) {
    for (let z = minZ + 0.15; z < maxZ; z += step) {
      const cand = { x, z };
      const d = Math.hypot(x - centroid.x, z - centroid.z);
      if (d < bestDist && isPointWalkableInPoly(cand, polygon, room, hideAutoSurfs, 0.30)) {
        best = cand;
        bestDist = d;
      }
    }
  }
  return best;
}

function disposeObject3D(root) {
  root.traverse(node => {
    const mesh = node;
    if (mesh.geometry && !mesh.userData?.sharedGeometry) mesh.geometry.dispose();
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    mats.filter(Boolean).forEach(m => {
      const std = m;
      if (std.map && !std.userData?.sharedMap) std.map.dispose();
      if (!m.userData?.shared) m.dispose();
    });
  });
}

export function RoomViewport3D({
  room,
  mode,
  selected,
  before,
  snap,
  snapWall,
  fullScreen = false,
  topOffset = 10,
  bottomOffset = 10,
  sideLeft = 12,
  sideRight = 12,
  controlsHidden = false,
  wideRow = null,
  menuItems = null,
  onSelect,
  onModeChange,
  onToggleBefore,
  onMoveObject,
  onResetPieces,
  onScannedObjects,
  onProblem
}) {
  const {
    colors,
    isDark
  } = useShopTheme();
  const hudGlassTint = isDark ? 'rgba(18, 20, 26, 0.58)' : 'rgba(246, 246, 248, 0.76)';
  const [size, setSize] = useState({
    width: 340,
    height: 284
  });
  // Phone on its side (`wideRow`: the page's own buttons for it): one slim row at the top, the joystick and the height
  // slider low in the corners, the rest in the ⋯ menu, so the room has the screen
  const wideHud = Boolean(wideRow);
  const compactModes = size.width < 760;
  const elevTrackLen = wideHud ? 84 : 116;
  const [menuOpen, setMenuOpen] = useState(false);
  const [glError, setGlError] = useState(false);
  const [pbrVersion, setPbrVersion] = useState(0);
  const [scanMeshVersion, setScanMeshVersion] = useState(0);
  // The photo-textured room: 'loading' (read and cut down), 'ready', or 'failed' (the rough square preview shows)
  const [scanLoad, setScanLoad] = useState('idle');
  // Every edit of the room (a moved piece, a colour) makes a new copy of it, scan included: the scan is loaded again
  // only when it really changed, or each move read all its photos again (a long stall, and on a phone the old and new
  // photos together could close the app)
  // (the crisp furniture comes later than the rest and is put in on its own)
  const scanMeshKey = useMemo(() => {
    const { cloudScanId: _i, crispUri: _u, crispStamp: _s, crispAwaited: _a, ...rest } = room.scanMesh || {};
    return JSON.stringify(rest);
  }, [room.scanMesh]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const scanMesh = useMemo(() => room.scanMesh, [scanMeshKey]);
  const hasTexturedScan = Boolean(room.scanMesh?.meshUri && room.scanMesh?.keyframes?.length);
  const hasCapturedMesh = Array.isArray(room.capturedMesh) && room.capturedMesh.length > 0;
  const hasAnyScan = hasTexturedScan || hasCapturedMesh;
  const scanUriKey = room.scanMesh?.meshUri || '';
  const [scanOverride, setScanOverride] = useState({
    key: '',
    value: null
  });
  const showScanMesh = scanOverride.key === scanUriKey && scanOverride.value !== null ? scanOverride.value : hasTexturedScan;
  const floorCustomized = !before && Boolean(room.floorMaterial.productId || room.scannedFloorMaterial);
  const [joyKnob, setJoyKnob] = useState({
    x: 0,
    y: 0
  });
  const [joyActive, setJoyActive] = useState(false);
  const minEyeY = 0.65;
  const maxEyeY = Math.max(1.35, room.ceilingHeight - 0.30);
  const defaultEyeY = Math.min(1.48, maxEyeY);
  const [elevHeight, setElevHeight] = useState(defaultEyeY);
  const [elevDragging, setElevDragging] = useState(false);
  const [hudMinimal, setHudMinimal] = useState(false);
  // The hint goes once it was there long enough to read
  const [hintRead, setHintRead] = useState('');
  // Pieces: touch a piece (or store furniture) in any view to slide it on the floor, a second finger twists it
  const [piecesMode, setPiecesMode] = useState(false);
  // Performance readout (fps, triangles drawn, GPU objects, JS heap where the engine tells it)
  const [debugOn, setDebugOn] = useState(false);
  const [debugStats, setDebugStats] = useState(null);
  const debugOnRef = useRef(false);
  useEffect(() => {
    debugOnRef.current = debugOn;
  }, [debugOn]);
  const statsRef = useRef({ frames: 0, t0: 0 });
  const center = useMemo(() => {
    const poly = room.floorPolygon;
    return {
      x: poly.reduce((s, p) => s + p.x, 0) / poly.length,
      z: poly.reduce((s, p) => s + p.z, 0) / poly.length
    };
  }, [room.floorPolygon]);
  const roomExtent = useMemo(() => {
    const maxR = Math.max(...room.floorPolygon.map(p => Math.hypot(p.x - center.x, p.z - center.z)), 2.2);
    return maxR * 2;
  }, [room.floorPolygon, center]);
  const defaultFpStart = useMemo(() => roomCenter(room), [room]);
  const defaultFpYaw = useMemo(() => {
    let bestYaw = 0.4;
    let bestDist = -1;
    const pts = room.floorPolygon;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const next = pts[(i + 1) % pts.length];
      const candidates = [p, {
        x: (p.x + next.x) * 0.5,
        z: (p.z + next.z) * 0.5
      }];
      for (const c of candidates) {
        const dx = c.x - defaultFpStart.x;
        const dz = c.z - defaultFpStart.z;
        const d = Math.hypot(dx, dz);
        if (d > bestDist) {
          bestDist = d;
          bestYaw = Math.atan2(-dx, -dz);
        }
      }
    }
    return bestYaw;
  }, [room.floorPolygon, defaultFpStart]);

  // Mutable Three.js scene references (accessed only inside GL lifecycle & gesture handlers)
  const glRef = useRef(null);
  const rendererRef = useRef(null);
  const sceneRef = useRef(null);
  const roomGroupRef = useRef(null);
  const perspCamRef = useRef(null);
  const orthoCamRef = useRef(null);
  const rafRef = useRef(null);
  // The room is drawn again only when something changed (the camera, a touch, the scene): a still room costs no drawing
  const dirtyUntilRef = useRef(0);
  const markDirty = (ms = 600) => {
    dirtyUntilRef.current = Math.max(dirtyUntilRef.current, Date.now() + ms);
  };
  const wallCutawayEntriesRef = useRef([]);
  const pbrMapsRef = useRef({});
  const scanFloorRef = useRef(null);
  const crispRef = useRef(null);
  const [crispOff, setCrispOff] = useState(false);
  const [hasCrisp, setHasCrisp] = useState(false);
  const crispOffRef = useRef(false);
  useEffect(() => {
    void storageGet(CRISP_OFF_KEY).then(v => setCrispOff(v === '1')).catch(() => {});
  }, []);
  useEffect(() => {
    crispOffRef.current = crispOff;
    dirtyUntilRef.current = Date.now() + 1500;
  }, [crispOff]);
  const scanMeshAssetsRef = useRef(null);
  /** Triangles of each furniture piece found in the loaded scan mesh, by scanSourceId. */
  const scanObjectsRef = useRef(null);
  /** The last split, kept per mesh file, because every room edit loads the mesh again. */
  const scanSplitCacheRef = useRef(null);
  const onScannedObjectsRef = useRef(onScannedObjects);
  const paletteDataRef = useRef(new Uint8Array(16 * 2 * 4));
  const wallPaintRef = useRef(null); // (the uniforms every painted wall shares)
  const wallMapRef = useRef(null); // (what the walls of the loaded room are painted from)
  const wallPickedAtRef = useRef(0);
  const onProblemRef = useRef(onProblem);
  useEffect(() => {
    onProblemRef.current = onProblem;
  }, [onProblem]);
  const scanShaderMatsRef = useRef([]);
  // The built photo room and each scanned piece, kept between rebuilds of the room and made again only when they
  // change: rebuilding all ~300 photo sections on every tap and every moved piece stalled phones (and for a moment
  // held two rooms in memory)
  const builtScanRef = useRef(null);
  const builtPiecesRef = useRef(new Map());
  const builtPatchesRef = useRef(null);
  const coverRef = useRef(null);
  const pendingCutRef = useRef(null);
  const aheadRef = useRef(null);
  const touchedRef = useRef(false);
  // The size of what is drawn on, in pixels. (iOS and Android only tell the drawing surface its size when it is made: after
  // turning the phone the room was still drawn at the upright size, over half of the screen)
  const surfaceRef = useRef(null);
  const roomRef = useRef(room);
  const walkPolyRef = useRef(room.floorPolygon);
  const lastRoomKeyRef = useRef('');
  const lastAimedScanUriRef = useRef('');
  const joyOriginRef = useRef({
    x: 0,
    y: 0
  });
  const joyTouchIdRef = useRef(null);
  const lookTouchIdRef = useRef(null);
  const elevTouchIdRef = useRef(null);
  const elevOriginRef = useRef({
    pageY: 0,
    startHeight: defaultEyeY
  });
  const elevLastTapRef = useRef(0);

  // Camera state refs for 60fps loop without triggering React rerenders on every drag pixel
  const cameraStateRef = useRef({
    orbitYaw: 0.72,
    orbitPitch: 0.56,
    orbitDist: 1.0,
    fpTargetX: defaultFpStart.x,
    fpTargetY: defaultEyeY,
    fpTargetZ: defaultFpStart.z,
    fpTargetYaw: defaultFpYaw,
    fpTargetPitch: -0.06,
    fpX: defaultFpStart.x,
    fpY: defaultEyeY,
    fpZ: defaultFpStart.z,
    fpYaw: defaultFpYaw,
    fpPitch: -0.06,
    joyX: 0,
    joyY: 0,
    lastFrameMs: 0,
    orthoZoom: 1.0,
    mode: mode,
    centerX: center.x,
    centerZ: center.z,
    extent: roomExtent,
    ceilingHeight: room.ceilingHeight,
    isDark,
    ghostForSurfels: false,
    showingTexturedScan: false
  });

  // Keys held down (web, with a keyboard): W/A/S/D, the arrows, Q/E, Shift
  const keysRef = useRef(new Set());
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return undefined;
    const MOVE = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight']);
    const typing = el => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || ''));
    const down = e => {
      if (!MOVE.has(e.code) || e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
      keysRef.current.add(e.code);
      if (e.code.startsWith('Arrow')) e.preventDefault();
    };
    const up = e => keysRef.current.delete(e.code);
    const clear = () => keysRef.current.clear();
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', clear);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', clear);
    };
  }, []);

  // Gesture tracking ref
  const gestureRef = useRef({
    startX: 0,
    startY: 0,
    moved: false,
    startYaw: 0,
    startPitch: 0,
    dragObjectId: null,
    dragObjectMesh: null,
    dragOffsetX: 0,
    dragOffsetZ: 0,
    latestPos: null
  });
  const [contextReady, setContextReady] = useState(0);

  // Sync scalar props into camera ref via effect (React Compiler safe)
  useEffect(() => {
    const cam = cameraStateRef.current;
    dirtyUntilRef.current = Date.now() + 1500;
    roomRef.current = room;
    onScannedObjectsRef.current = onScannedObjects;
    cam.mode = mode;
    cam.centerX = center.x;
    cam.centerZ = center.z;
    cam.extent = roomExtent;
    cam.ceilingHeight = room.ceilingHeight;
    cam.isDark = isDark;
    cam.ghostForSurfels = showScanMesh && hasCapturedMesh && (!hasTexturedScan || scanLoad === 'failed');
    const hideAutoSurfs = Boolean(showScanMesh && hasTexturedScan);
    cam.showingTexturedScan = hideAutoSurfs;
    const roomKey = `${room.name}|${room.floorPolygon.map(p => `${p.x},${p.z}`).join(';')}`;
    if (lastRoomKeyRef.current !== roomKey) {
      lastRoomKeyRef.current = roomKey;
      lastAimedScanUriRef.current = '';
      walkPolyRef.current = computeFittedBackingPolygon(room.floorPolygon, scanMeshAssetsRef.current?.chunks, room.ceilingHeight);
      const safeStart = findSafeInteriorPoint(walkPolyRef.current, room, hideAutoSurfs, defaultFpStart);
      cam.fpTargetX = safeStart.x;
      cam.fpTargetZ = safeStart.z;
      cam.fpX = safeStart.x;
      cam.fpZ = safeStart.z;
      cam.fpTargetY = defaultEyeY;
      cam.fpY = defaultEyeY;
      const loadedCentroid = scanMeshAssetsRef.current?.centroid;
      if (loadedCentroid && room.scanMesh?.meshUri) {
        const dx = loadedCentroid.x - cam.fpX;
        const dz = loadedCentroid.z - cam.fpZ;
        if (Math.hypot(dx, dz) > 0.15) {
          lastAimedScanUriRef.current = room.scanMesh.segmentMeshUri || room.scanMesh.meshUri;
          const aimYaw = Math.atan2(-dx, -dz);
          cam.fpTargetYaw = aimYaw;
          cam.fpTargetPitch = -0.04;
          cam.fpYaw = aimYaw;
          cam.fpPitch = -0.04;
        } else {
          cam.fpTargetYaw = defaultFpYaw;
          cam.fpTargetPitch = -0.06;
          cam.fpYaw = defaultFpYaw;
          cam.fpPitch = -0.06;
        }
      } else {
        cam.fpTargetYaw = defaultFpYaw;
        cam.fpTargetPitch = -0.06;
        cam.fpYaw = defaultFpYaw;
        cam.fpPitch = -0.06;
      }
    } else if (!isPointWalkableInPoly({
      x: cam.fpTargetX,
      z: cam.fpTargetZ
    }, walkPolyRef.current, room, hideAutoSurfs, 0.28)) {
      const safeStart = findSafeInteriorPoint(walkPolyRef.current, room, hideAutoSurfs, defaultFpStart);
      cam.fpTargetX = safeStart.x;
      cam.fpTargetZ = safeStart.z;
      cam.fpX = safeStart.x;
      cam.fpZ = safeStart.z;
    }
    if (sceneRef.current) {
      const bg = showScanMesh && hasTexturedScan ? '#1d2226' : isDark ? '#1a2022' : '#edf0ef';
      sceneRef.current.background = new THREE.Color(bg);
    }
  }, [mode, center, roomExtent, room, defaultFpStart, defaultFpYaw, defaultEyeY, isDark, showScanMesh, hasTexturedScan, hasCapturedMesh, onScannedObjects, scanLoad]);

  // Load binary textured scan mesh + JPEG textures asynchronously
  useEffect(() => {
    let active = true;
    const prev = scanMeshAssetsRef.current;
    scanMeshAssetsRef.current = null;
    crispRef.current = null;
    scanObjectsRef.current = null;
    if (prev) prev.dispose();
    const manifest = scanMesh;
    if (!manifest?.meshUri || !manifest?.keyframes?.length) {
      setScanLoad('idle');
      return () => {
        active = false;
      };
    }
    setScanLoad('loading');
    void loadScanMeshAssets(manifest).then(async assets => {
      if (!active) {
        assets?.dispose();
        return;
      }
      if (assets) {
        // Each photo cut to the part the room uses, before any is drawn whole (a room's photos were ~1.1 GB on the GPU)
        try {
          let renderer = rendererRef.current;
          for (let i = 0; !renderer && active && i < 600; i++) {
            await new Promise(resolve => setTimeout(resolve, 50));
            renderer = rendererRef.current;
          }
          if (renderer && active) await compactScanTextures(renderer, assets.chunks, () => !active);
          // (not of the crisp pieces, whose solid models are hardly seen: their pictures are loaded once they are)
          if (renderer && active) await packStage2(renderer, assets.stage2, id => !assets.crisp?.ids.includes(id), () => !active);
        } catch {
          // drawn from the whole photos, as before
        }
        if (active && assets.stage2?.flat) {
          try {
            readOnSheets(rendererRef.current, assets.stage2.flat, assets.chunks);
            assets.stage2.flat.picture.anisotropy = Math.min(8, rendererRef.current.capabilities.getMaxAnisotropy());
          } catch (err) {
            console.warn('The walls and ceiling stay as scanned', err);
            assets.stage2.flat = null;
          }
        }
        if (!active) {
          assets.dispose();
          return;
        }
      }
      // Photo outlines from the cloud (optional): without them pieces are cut by shape alone
      let photoLabels = null;
      if (assets && manifest.cloudEnhanced && manifest.photoLabelsUri) {
        try {
          photoLabels = JSON.parse(await readText(manifest.photoLabelsUri));
        } catch {
          photoLabels = null;
        }
        if (!active) {
          assets.dispose();
          return;
        }
      }
      // The cloud's own piece list (found in wide pictures of the scan; solid models checked against the scan)
      let regroup = null;
      if (assets && manifest.cloudEnhanced && manifest.regroupUri) {
        try {
          regroup = JSON.parse(await readText(manifest.regroupUri));
        } catch {
          regroup = null;
        }
        if (!active) {
          assets.dispose();
          return;
        }
      }
      // Only the cloud mesh is clean enough to cut into pieces; the phone mesh's walls are too wavy
      // (in small steps, or no button answers for many seconds; the room is drawn only once it is cut)
      let cutObjects = null;
      if (assets && manifest.cloudEnhanced) {
        try {
          const cached = scanSplitCacheRef.current;
          // (the second stage's evened-colour mesh has the same triangles: the pieces keep their source and places)
          const meshKey = manifest.segmentMeshUri || manifest.meshUri;
          const source = `${meshKey}${photoLabels ? '#photo' : ''}${regroup ? '#regroup' : ''}${manifest.piecesStamp ? `@${manifest.piecesStamp}` : ''}`;
          const cut = manifest.pieceCut || roomRef.current;
          let found = cached?.source === source ? cached.found : null;
          if (!found) {
            found = await inSlices(segmentScanObjectsSteps(assets.chunks, cut.floorPolygon, cut.ceilingHeight, photoLabels), () => !active);
            if (!found) {
              assets.dispose();
              return;
            }
            if (regroup) {
              // furniture stands as solid models: bits of wall dropped from a piece stay, or the wall has holes
              keepWallBits(found, assets.chunks);
              applyRegroup(found, assets.chunks, regroup);
              thingsOnTop(found, assets.chunks, cut.floorPolygon, cut.ceilingHeight);
              // (doors, curtains and windows, which stay as they are when a wall is painted)
            }
          }
          scanSplitCacheRef.current = {
            source,
            found
          };
          cutObjects = {
            source,
            objects: found.objects,
            triangles: found.triangles,
            under: found.under,
            loose: found.loose,
            extra: found.extra || null,
            onTop: found.onTop || null,
            solid: !!regroup,
            polygon: cut.floorPolygon,
            outline: null
          };
          if (regroup) await inSlices(wallBulgesAhead(assets.chunks, cutObjects.polygon), () => !active);
        } catch {
          cutObjects = null;
        }
        if (!active) {
          assets.dispose();
          return;
        }
      }
      scanMeshAssetsRef.current = assets;
      scanObjectsRef.current = cutObjects;
      if (cutObjects) onScannedObjectsRef.current?.(cutObjects.objects, cutObjects.source);
      const cam = cameraStateRef.current;
      const fitted = computeFittedBackingPolygon(roomRef.current.floorPolygon, assets?.chunks, roomRef.current.ceilingHeight);
      walkPolyRef.current = fitted;
      if (!isPointWalkableInPoly({ x: cam.fpTargetX, z: cam.fpTargetZ }, fitted, roomRef.current, true, 0.28)) {
        const safeStart = findSafeInteriorPoint(fitted, roomRef.current, true, roomCenter(roomRef.current));
        cam.fpTargetX = safeStart.x;
        cam.fpTargetZ = safeStart.z;
        cam.fpX = safeStart.x;
        cam.fpZ = safeStart.z;
      }
      if (assets?.centroid && lastAimedScanUriRef.current !== (manifest.segmentMeshUri || manifest.meshUri)) {
        lastAimedScanUriRef.current = manifest.segmentMeshUri || manifest.meshUri;
        const dx = assets.centroid.x - cam.fpX;
        const dz = assets.centroid.z - cam.fpZ;
        if (Math.hypot(dx, dz) > 0.15) {
          const aimYaw = Math.atan2(-dx, -dz);
          cam.fpTargetYaw = aimYaw;
          cam.fpTargetPitch = -0.04;
          cam.fpYaw = aimYaw;
          cam.fpPitch = -0.04;
        }
      }
      setScanLoad(assets ? 'ready' : 'failed');
      setScanMeshVersion(v => v + 1);
    });
    return () => {
      active = false;
    };
  }, [scanMesh]);

  // The crisp furniture, arrived while the room is open: only the pieces change, the room stays as it is
  const crispUri = room.scanMesh?.crispUri || '';
  useEffect(() => {
    const assets = scanMeshAssetsRef.current;
    if (scanLoad !== 'ready' || !assets?.spare || !crispUri || assets.crispUri === crispUri) return undefined;
    let active = true;
    void loadCrisp(crispUri).then(crisp => {
      if (!active || !crisp || scanMeshAssetsRef.current !== assets) return;
      assets.crispLayer?.dispose();
      crispRef.current?.mesh.removeFromParent();
      crispRef.current = null;
      Object.assign(assets, { crisp, crispUri, crispLayer: undefined, ghostParts: undefined });
      setScanMeshVersion(v => v + 1);
    });
    return () => {
      active = false;
    };
  }, [crispUri, scanLoad]);

  // Update 16x2 wall paint palette & sheen texture reactively without geometry rebuild
  useEffect(() => {
    dirtyUntilRef.current = Date.now() + 1500;
    const data = paletteDataRef.current;
    for (let i = 0; i < 16; i++) {
      const wall = room.walls[i];
      const off = i * 4;
      const sheenOff = (16 + i) * 4;
      if (wall) {
        const applied = !before && isPainted(wall);
        const [r, g, b] = parseHexBytes(wall.material.color);
        data[off] = r;
        data[off + 1] = g;
        data[off + 2] = b;
        data[off + 3] = applied ? 255 : 0;
        data[sheenOff] = paintFinishSheenByte(wall.material.paintFinish);
        data[sheenOff + 1] = 0;
        data[sheenOff + 2] = 0;
        data[sheenOff + 3] = 255;
      } else {
        data[off] = 238;
        data[off + 1] = 232;
        data[off + 2] = 221;
        data[off + 3] = 0;
        data[sheenOff] = 0;
        data[sheenOff + 1] = 0;
        data[sheenOff + 2] = 0;
        data[sheenOff + 3] = 255;
      }
    }
    if (wallPaintRef.current) {
      wallPaintRef.current.uWallPalette.value.needsUpdate = true;
      wallPaintRef.current.uWallAny.value = room.walls.some((wall, i) => data[i * 4 + 3] > 0) ? 1 : 0;
    }
    const showPaintVal = before ? 0.0 : 1.0;
    const scanMaxY = mode === 'first' ? 999.0 : Math.max(1.5, room.ceilingHeight - 0.18);
    for (const mat of scanShaderMatsRef.current) {
      if (mat.uniforms?.uShowPaint) {
        mat.uniforms.uShowPaint.value = showPaintVal;
      }
      if (mat.uniforms?.uMaxY) {
        mat.uniforms.uMaxY.value = scanMaxY;
      }
    }
  }, [room.walls, room.ceilingHeight, before, floorCustomized, mode, scanMeshVersion, showScanMesh, contextReady]);

  // The chosen wall lights up for a moment and keeps a line round it
  useEffect(() => {
    const paint = wallPaintRef.current;
    if (!paint) return;
    const pick = before ? -1 : selected === 'walls' ? ALL_WALLS : room.walls.findIndex(wall => wall.id === selected);
    if (paint.uWallPick.value !== pick) wallPickedAtRef.current = Date.now();
    paint.uWallPick.value = pick;
    dirtyUntilRef.current = Math.max(dirtyUntilRef.current, Date.now() + 1500);
  }, [selected, before, room.walls, contextReady]);

  // Preload 1K PBR wood & stone flooring textures asynchronously
  useEffect(() => {
    let active = true;
    void Promise.all([loadPbrFloorMaps('wood'), loadPbrFloorMaps('tile')]).then(([wood, tile]) => {
      if (!active) return;
      let updated = false;
      if (wood) {
        pbrMapsRef.current.wood = wood;
        updated = true;
      }
      if (tile) {
        pbrMapsRef.current.tile = tile;
        updated = true;
      }
      if (updated) setPbrVersion(v => v + 1);
    });
    return () => {
      active = false;
    };
  }, []);

  // Rebuild Three.js room meshes whenever room, selection, mode, or loaded textures change
  useEffect(() => {
    const roomGroup = roomGroupRef.current;
    if (!roomGroup) return;
    while (roomGroup.children.length > 0) {
      const child = roomGroup.children[0];
      roomGroup.remove(child);
      if (!child.userData?.kept) disposeObject3D(child);
    }
    const keptScan = builtScanRef.current;
    builtScanRef.current = null;
    const keptPieces = builtPiecesRef.current;
    builtPiecesRef.current = new Map();
    const keptPatches = builtPatchesRef.current;
    builtPatchesRef.current = null;
    wallCutawayEntriesRef.current = [];
    scanShaderMatsRef.current = [];
    if (crispRef.current) crispRef.current.mesh.visible = false;
    crispRef.current = null;

    const showingTexturedScan = Boolean(showScanMesh && hasTexturedScan && scanMeshAssetsRef.current);
    // The rough square preview only stands in when there is no photo room, or it could not be loaded (not while it loads)
    const ghostForSurfels = Boolean(showScanMesh && !showingTexturedScan && hasCapturedMesh && (!hasTexturedScan || scanLoad === 'failed'));

    const scanObjects = showingTexturedScan && scanObjectsRef.current && room.scannedObjectsSource === scanObjectsRef.current.source
      ? scanObjectsRef.current
      : null;
    if (!showingTexturedScan) {
      // (the scan is away: work half done on it would fail, and its walls then took no colour once it is back)
      aheadRef.current = null;
      if (wallMapRef.current && !wallMapRef.current.paint) wallMapRef.current = null;
    }
    // A new floor in the photo room: the scanned floor found triangle by triangle (all of it, and none of the pieces)
    // (found too once a piece has moved or was put away: it leaves the floor round its feet behind)
    const pieceMoved = !!scanObjects && leftPieceIds(scanObjects, room.placedProducts).length > 0;
    if (scanObjects && (aheadRef.current?.scanObjects !== scanObjects || aheadRef.current.polyKey !== outlineKey(room.floorPolygon))) {
      const assets = scanMeshAssetsRef.current;
      aheadRef.current = { scanObjects, polyKey: outlineKey(room.floorPolygon), work: { walls: wallsAhead(scanObjects, assets.chunks), floor: scanFloorSteps(scanFloorRef, rendererRef.current, assets, scanObjects, room.floorPolygon), paint: null, newFloor: null, pieces: null } };
    }
    if (showingTexturedScan && scanObjects && (floorCustomized || pieceMoved)) workAhead(aheadRef.current.work, 'floor');
    const scanFloor = showingTexturedScan && (floorCustomized || pieceMoved)
      ? scanFloorFor(scanFloorRef, rendererRef.current, scanMeshAssetsRef.current, scanObjects, room.floorPolygon, room.ceilingHeight, scanObjects ? leftPieceIds(scanObjects, room.placedProducts) : [], floorCustomized)
      : null;
    const newScanFloor = floorCustomized ? scanFloor : null;

    // 1. Floor polygon: keep real photo-textured scanned floor by default in 3D Scan mode;
    // draw synthetic/1K PBR floor only when not in 3D Scan mode OR when user customized flooring
    const floorShape = new THREE.Shape();
    room.floorPolygon.forEach((p, idx) => idx === 0 ? floorShape.moveTo(p.x, -p.z) : floorShape.lineTo(p.x, -p.z));
    floorShape.closePath();
    const floorGeo = new THREE.ShapeGeometry(floorShape);
    const floorKind = room.floorMaterial.kind;
    const pbrKey = floorKind === 'tile' ? 'tile' : floorKind === 'wood' || floorKind === 'vinyl' ? 'wood' : null;
    const pbrSet = pbrKey ? pbrMapsRef.current[pbrKey] : undefined;
    if (newScanFloor && pbrSet && pbrKey) {
      // Drawn like the scan (the photos' own values), in the light the photos saw on the old floor; it reaches a
      // little under the walls' scanned foot, at the scanned floor's own height
      const grown = grownOutline(room.floorPolygon, 0.04);
      const grownShape = new THREE.Shape();
      grown.forEach((p, idx) => idx === 0 ? grownShape.moveTo(p.x, -p.z) : grownShape.lineTo(p.x, -p.z));
      grownShape.closePath();
      const floorMesh = new THREE.Mesh(new THREE.ShapeGeometry(grownShape), createScanFloorMaterial(room.floorMaterial, pbrSet, pbrKey, newScanFloor.light, newScanFloor.exposure, newScanFloor));
      floorMesh.rotation.x = -Math.PI / 2;
      floorMesh.position.y = newScanFloor.found.typical - 0.002;
      floorMesh.userData = {
        selectId: 'floor'
      };
      roomGroup.add(floorMesh);
    } else if (!showingTexturedScan || floorCustomized) {
      let floorMat;
      if (pbrSet && pbrKey) {
        const metres = pbrKey === 'wood' ? 1.7 : 2.4;
        const rot = (room.floorMaterial.rotation || 0) * Math.PI / 180 + (pbrKey === 'wood' ? Math.PI / 2 : 0);
        [pbrSet.diff, pbrSet.normal, pbrSet.roughness].forEach(tex => {
          tex.center.set(0.5, 0.5);
          tex.repeat.set(1 / metres, 1 / metres);
          tex.rotation = rot;
        });
        floorMat = new THREE.MeshStandardMaterial({
          color: computeFloorTintColor(room.floorMaterial.color, pbrKey),
          map: pbrSet.diff,
          normalMap: pbrSet.normal,
          normalScale: new THREE.Vector2(floorKind === 'vinyl' ? 0.14 : 0.34, floorKind === 'vinyl' ? 0.14 : 0.34),
          roughnessMap: pbrSet.roughness,
          roughness: floorKind === 'tile' ? 0.72 : 0.88,
          metalness: 0
        });
        floorMat.userData = {
          sharedMap: true
        };
      } else {
        const floorTex = createProceduralSurfaceTexture(room.floorMaterial);
        floorMat = new THREE.MeshStandardMaterial({
          map: floorTex,
          roughness: floorKind === 'tile' ? 0.65 : 0.9,
          metalness: 0
        });
      }
      if (ghostForSurfels) {
        floorMat.transparent = true;
        floorMat.opacity = 0.32;
      }
      const floorMesh = new THREE.Mesh(floorGeo, floorMat);
      floorMesh.rotation.x = -Math.PI / 2;
      if (showingTexturedScan && floorCustomized) {
        floorMesh.renderOrder = 1;
      }
      floorMesh.userData = {
        selectId: 'floor'
      };
      roomGroup.add(floorMesh);
    }
    if (selected === 'floor') {
      const floorEdges = new THREE.LineSegments(new THREE.EdgesGeometry(floorGeo), new THREE.LineBasicMaterial({
        color: '#e96b32'
      }));
      floorEdges.rotation.x = -Math.PI / 2;
      floorEdges.position.y = 0.015;
      roomGroup.add(floorEdges);
    }

    // Clean dark backdrop when inspecting actual 3D scan; subtle ground plane in Clean model mode
    if (sceneRef.current) {
      sceneRef.current.background = new THREE.Color(showingTexturedScan ? '#1d2226' : isDark ? '#1a2022' : '#edf0ef');
    }
    if (!showingTexturedScan) {
      const ground = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.MeshStandardMaterial({
        color: isDark ? '#1e2427' : '#e3e8e6',
        roughness: 1
      }));
      ground.rotation.x = -Math.PI / 2;
      ground.position.y = -0.04;
      roomGroup.add(ground);
    }

    // Optional ceiling only in Clean model Walk-Inside mode
    if (mode === 'first' && !showingTexturedScan) {
      const ceilGeo = floorGeo.clone();
      if (ceilGeo.index) {
        const idx = ceilGeo.index;
        for (let i = 0; i < idx.count; i += 3) {
          const a = idx.getX(i);
          idx.setX(i, idx.getX(i + 2));
          idx.setX(i + 2, a);
        }
        ceilGeo.computeVertexNormals();
      }
      const ceilMesh = new THREE.Mesh(ceilGeo, new THREE.MeshStandardMaterial({
        color: room.ceilingMaterial.color || '#f4f2ee',
        roughness: 0.95
      }));
      ceilMesh.rotation.x = -Math.PI / 2;
      ceilMesh.position.y = room.ceilingHeight;
      roomGroup.add(ceilMesh);
    }

    // 2. Parametric Clean Model walls & openings OR subtle sampled-color backing shell in 3D Scan mode
    if (showingTexturedScan) {
      const floorDim = mode === 'first' ? 0.86 : 0.74;
      const wallDim = mode === 'first' ? 0.92 : 0.78;
      const chunks = scanMeshAssetsRef.current?.chunks;
      const backingPoly = computeFittedBackingPolygon(room.floorPolygon, chunks, room.ceilingHeight);
      walkPolyRef.current = backingPoly;
      const backingShape = new THREE.Shape();
      backingPoly.forEach((p, idx) => idx === 0 ? backingShape.moveTo(p.x, -p.z) : backingShape.lineTo(p.x, -p.z));
      backingShape.closePath();
      const backingFloorGeo = backingPoly === room.floorPolygon ? floorGeo : new THREE.ShapeGeometry(backingShape);
      // The cloud's filled walls, floor and ceiling stand in for the plain backing, so holes and the spots moved
      // pieces leave show the room
      const filled = scanMeshAssetsRef.current?.filledSurfaces;
      if (filled?.length) addFilledSurfaces(roomGroup, filled, room, mode, floorCustomized);
      // The cloud's patches cover the holes and the spots moved pieces leave: no plain backing behind the room then
      const stage2 = scanMeshAssetsRef.current?.stage2;
      const patched = !!stage2?.patches?.length && !!wallPaintRef.current;
      if (patched) {
        setFlatSheets(wallPaintRef.current, stage2.flat);
        let patches = keptPatches;
        if (patches?.stage2 !== stage2 || patches.paint !== wallPaintRef.current) patches = buildStage2Patches(stage2, wallPaintRef.current);
        showStage2Patches(patches, room, scanObjects ? leftPieceIds(scanObjects, room.placedProducts) : [], scanObjects?.onTop, mode, floorCustomized, !before, mode === 'first' ? 999.0 : Math.max(1.5, room.ceilingHeight - 0.18));
        builtPatchesRef.current = patches;
        roomGroup.add(patches.group);
      }

      if (!floorCustomized && !filled?.length && !patched) {
        const backFloorColor = new THREE.Color(room.floorMaterial.color || '#cbc0ae');
        const floorLum = 0.2126 * backFloorColor.r + 0.7152 * backFloorColor.g + 0.0722 * backFloorColor.b;
        if (floorLum < 0.58) {
          backFloorColor.lerp(new THREE.Color('#cbc0ae'), 0.65);
        }
        backFloorColor.multiplyScalar(floorDim);
        const backFloorMat = new THREE.MeshStandardMaterial({
          color: backFloorColor,
          map: createSubtleFloorBackingTexture(),
          roughness: 0.96,
          metalness: 0,
          depthWrite: false
        });
        const backFloor = new THREE.Mesh(backingFloorGeo, backFloorMat);
        backFloor.rotation.x = -Math.PI / 2;
        backFloor.position.y = 0;
        backFloor.renderOrder = -10;
        backFloor.userData = {
          selectId: 'floor',
          isBackingShell: true
        };
        roomGroup.add(backFloor);
      }

      const resolveBackingWallColor = buildWarmBackingWallResolver(room.walls);
      const polySign = signedArea(backingPoly) >= 0 ? 1 : -1;
      const useInsetWalls = backingPoly.length === room.walls.length;
      const backWallCutH = mode === 'first' ? null : Math.max(1.5, room.ceilingHeight - 0.18);
      if (!filled?.length && !patched) room.walls.forEach((wall, idx) => {
        const wStart = useInsetWalls ? backingPoly[idx] : wall.start;
        const wEnd = useInsetWalls ? backingPoly[(idx + 1) % backingPoly.length] : wall.end;
        const wHeight = backWallCutH !== null ? Math.min(wall.height, backWallCutH) : wall.height;
        const dx = wEnd.x - wStart.x;
        const dz = wEnd.z - wStart.z;
        const angle = -Math.atan2(dz, dx);

        const backWallGeo = buildBackingWallGeometry({
          ...wall,
          start: wStart,
          end: wEnd,
          height: wHeight
        }, polySign, chunks);
        const backWallMat = new THREE.MeshStandardMaterial({
          color: resolveBackingWallColor(wall.material.color || '#e2ddd5').multiplyScalar(wallDim),
          roughness: 0.96,
          metalness: 0,
          side: THREE.FrontSide,
          depthWrite: false
        });
        const backWall = new THREE.Mesh(backWallGeo, backWallMat);
        backWall.position.set(wStart.x, 0, wStart.z);
        backWall.rotation.set(0, angle, 0);
        backWall.renderOrder = -10;
        backWall.userData = {
          selectId: wall.id,
          isBackingShell: true
        };
        roomGroup.add(backWall);
      });

      if (mode === 'first' && !filled?.some(p => p.kind === 'ceiling') && !patched) {
        const backCeilGeo = backingFloorGeo.clone();
        if (backCeilGeo.index) {
          const idx = backCeilGeo.index;
          for (let i = 0; i < idx.count; i += 3) {
            const a = idx.getX(i);
            idx.setX(i, idx.getX(i + 2));
            idx.setX(i + 2, a);
          }
          backCeilGeo.computeVertexNormals();
        }
        const backCeil = new THREE.Mesh(backCeilGeo, new THREE.MeshStandardMaterial({
          color: new THREE.Color(room.ceilingMaterial.color || '#eae6df').multiplyScalar(0.92),
          roughness: 0.96,
          metalness: 0,
          depthWrite: false
        }));
        backCeil.rotation.x = -Math.PI / 2;
        backCeil.position.y = room.ceilingHeight;
        backCeil.renderOrder = -10;
        backCeil.userData = {
          isBackingShell: true
        };
        roomGroup.add(backCeil);
      }
    } else {
      walkPolyRef.current = room.floorPolygon;
      const polySign = signedArea(room.floorPolygon) >= 0 ? 1 : -1;
      const flip = polySign < 0;

      room.walls.forEach(wall => {
        const dx = wall.end.x - wall.start.x;
        const dz = wall.end.z - wall.start.z;
        const len = Math.hypot(dx, dz) || 1;
        const inNx = -dz / len * polySign;
        const inNz = dx / len * polySign;
        const angle = -Math.atan2(dz, dx);

        const wallGroup = new THREE.Group();
        wallGroup.position.set(wall.start.x, 0, wall.start.z);
        wallGroup.rotation.set(0, angle, 0);
        const wallGeo = buildWallGeometry(wall, flip);
        const wallTex = createProceduralSurfaceTexture(wall.material);
        const wallMat = new THREE.MeshStandardMaterial({
          map: wallTex,
          roughness: paintFinishRoughness(wall.material.paintFinish),
          metalness: 0,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: ghostForSurfels ? 0.16 : 1,
          depthWrite: !ghostForSurfels
        });
        const wallMesh = new THREE.Mesh(wallGeo, wallMat);
        wallMesh.userData = {
          selectId: wall.id
        };
        wallGroup.add(wallMesh);
        wallCutawayEntriesRef.current.push({
          midX: (wall.start.x + wall.end.x) / 2,
          midZ: (wall.start.z + wall.end.z) / 2,
          nx: inNx,
          nz: inNz,
          material: wallMat
        });
        if (selected === wall.id || selected === 'walls') {
          const edges = new THREE.LineSegments(new THREE.EdgesGeometry(wallGeo), new THREE.LineBasicMaterial({
            color: '#e96b32'
          }));
          wallGroup.add(edges);
        }

        // Window glass + 3D trim frames
        wall.openings.forEach(o => {
          const openingGroup = new THREE.Group();
          openingGroup.position.set(o.offset + o.width / 2, o.bottom + o.height / 2, 0);
          if (o.type === 'window') {
            const glass = new THREE.Mesh(new THREE.PlaneGeometry(o.width, o.height), new THREE.MeshStandardMaterial({
              color: '#cce4ea',
              transparent: true,
              opacity: 0.32,
              roughness: 0.15,
              side: THREE.DoubleSide
            }));
            openingGroup.add(glass);
          }
          const frameMat = new THREE.MeshStandardMaterial({
            color: '#f5f0e8',
            roughness: 0.72
          });
          const frameParts = [[0, -o.height / 2, o.width + 0.07, 0.05], [0, o.height / 2, o.width + 0.07, 0.05], [-o.width / 2, 0, 0.05, o.height], [o.width / 2, 0, 0.05, o.height]];
          frameParts.forEach(([fx, fy, fw, fh]) => {
            const bar = new THREE.Mesh(new THREE.BoxGeometry(fw, fh, 0.09), frameMat);
            bar.position.set(fx, fy, 0);
            openingGroup.add(bar);
          });
          wallGroup.add(openingGroup);
        });
        roomGroup.add(wallGroup);
      });
    }

    // 3. Placed 3D furniture & hardware fixtures (hide auto-detected ar-surf-* placeholder boxes in 3D Scan mode)
    room.placedProducts.forEach(item => {
      if (showingTexturedScan && !item.productId && String(item.id || '').startsWith('ar-surf-')) {
        return;
      }
      if (item.kind === 'scanned' && scanObjects) {
        return;
      }
      const furniture = buildFurnitureGroup(item, selected === item.id);
      furniture.renderOrder = 1;
      roomGroup.add(furniture);
    });

    // 4. Realistic photo-textured RGB-D scan mesh OR surfel fallback
    if (showingTexturedScan && scanMeshAssetsRef.current && wallPaintRef.current) {
      const scanMaxY = mode === 'first' ? 999.0 : Math.max(1.5, room.ceilingHeight - 0.18);
      const chunks = scanMeshAssetsRef.current.chunks;
      const crisp = scanObjects ? crispLayerOf(scanMeshAssetsRef.current, rendererRef.current, wallPaintRef.current) : null;
      let hidden = null;
      let scanKey = '';
      if (scanObjects) {
        // The scanned floor under a piece goes too once nothing stands there any more, so the plain floor shows
        const leftSpots = leftPieceIds(scanObjects, room.placedProducts);
        // (worked out only when the photo room is cut anew, in steps)
        hidden = function* () {
          // (as scanned: a deleted piece is in no list of the room's any more)
          const moved = scanObjects.objects.filter(item => leftSpots.includes(item.scanSourceId) && item.scanOrigin && item.dimensions);
          const isLow = id => scanFloor?.found.colourChecked && moved.some(item => item.scanSourceId === id && item.dimensions.height < LYING_PIECE_M);
          const ghosts = ghostParts(scanMeshAssetsRef.current);
          const ghostsOf = ids => ids.map(id => ghosts.get(id)).filter(Boolean);
          const lowGhosts = ghostsOf(leftSpots.filter(isLow)).map(parts => ghostsWithoutThings(chunks, scanFloor.found, parts));
          const cut = buildScanCutout(chunks, [...scanObjects.triangles.values(), ...(scanObjects.loose ? scanObjects.loose.values() : []), ...leftSpots.map(id => scanObjects.under.get(id) || []), ...ghostsOf(leftSpots.filter(id => !isLow(id))), ...lowGhosts]);
          yield;
          // and the loose bits each moved piece left floating in its spot (round a mat they are things beside it)
          const emptied = moved.filter(item => !isLow(item.scanSourceId));
          cutParts(chunks, cut, strayBits(chunks, cut, emptied));
          yield;
          // and the scraps of its scanned surface that would stick out of crisp furniture
          if (crisp) cutParts(chunks, cut, ghosts.get('crisp'));
          // and what lay on a mat that has gone, or its own edge, that joined no piece
          if (scanFloor?.found.colourChecked) cutParts(chunks, cut, bitsLeftLying(chunks, scanFloor.found, moved.map(item => ({ parts: scanObjects.triangles.get(item.scanSourceId), height: item.dimensions.height }))));
          yield;
          // and the crumbs of a piece's lower edge on the floor it stood on
          if (scanFloor?.found.colourChecked && emptied.length) {
            cutParts(chunks, cut, floorScraps(chunks, scanFloor.found.floor.map((floor, c) => floor.map((on, t) => on || (cut[c]?.[t] ?? 0))), emptied));
            yield;
          }
          // and the wall where it swells out into the furniture against it (the piece's wall fill shows behind)
          // (as scanned: behind a deleted piece too)
          const pieces = scanObjects.objects.filter(item => item.scanOrigin && item.dimensions);
          cutParts(chunks, cut, wallBulges(chunks, scanObjects.polygon || room.floorPolygon, cut, pieces));
          // and before a clean flat wall every small bit that now ends in an emptied spot: a pipe or a cable goes on past it
          if (chunks.some(chunk => chunk.sheet)) {
            yield;
            const shows = chunks.map((chunk, c) => (chunk.sheet ? chunk.sheet.triangles.map((on, t) => on || (cut[c]?.[t] ?? 0)) : cut[c]));
            const outline = scanObjects.polygon || room.floorPolygon;
            const onWall = (x, z) => outline.some((a, i) => segmentDistance({ x, z }, a, outline[(i + 1) % outline.length]) < 0.12);
            cutParts(chunks, cut, strayBits(chunks, shows, emptied, { keepFlush: false, onWall }));
            yield;
            // and furniture's scraps on them
            cutParts(chunks, cut, wallScraps(chunks, shows.map((on, c) => (chunks[c].sheet ? on.map((v, t) => v || (cut[c]?.[t] ?? 0)) : cut[c])), pieces, onWall));
          }
          return cut;
        };
        scanKey = `${scanObjects.source}|${leftSpots.join(',')}|${crisp ? 'crisp' : ''}`;
      }
      // the scanned floor goes; the new one shows in its place
      if (newScanFloor) scanKey = `${scanKey}|floor:${newScanFloor.polyKey}:${!!newScanFloor.found.colourChecked}:${newScanFloor.cut?.texture.uuid}`;
      const assets = scanMeshAssetsRef.current;
      const oldFloor = newScanFloor?.cut || null;
      const floorCut = newScanFloor ? newScanFloor.found.floor : null;
      let built = keptScan;
      if (!built || built.assets !== assets || built.paint !== wallPaintRef.current || built.oldFloor !== oldFloor) built = buildTexturedScanGroup(assets, wallPaintRef.current, oldFloor);
      viewScanGroup(built, !before, mode === 'first', scanMaxY);
      const pending = pendingCutRef.current;
      if (built.cutKey === scanKey || built !== pending?.built || scanKey !== pending.key) pendingCutRef.current = null;
      if (built.cutKey !== scanKey && !pendingCutRef.current) {
        const { cuts } = built;
        const steps = (function* () {
          const cut = cuts.get(scanKey) || (hidden ? yield* hidden() : null);
          // (the last few are kept: Before/after goes to and fro between two)
          cuts.delete(scanKey);
          cuts.set(scanKey, cut);
          if (cuts.size > 4) cuts.delete(cuts.keys().next().value);
          return cut;
        })();
        // a piece was let go: it stands there at once, and what it left behind goes over the next frames
        if (built.cutKey !== null && !cuts.has(scanKey) && !floorCut) pendingCutRef.current = { built, key: scanKey, steps, floorCut };
        else cutScanGroup(built, scanKey, finish(steps), floorCut);
      }
      builtScanRef.current = built;
      const { group, materials, geometries } = built;
      scanShaderMatsRef.current = materials;
      roomGroup.add(group);
      // Moved or removed pieces leave the plain backing floor and walls visible where they stood
      if (scanObjects) {
        room.placedProducts.forEach(item => {
          const parts = item.kind === 'scanned' ? scanObjects.triangles.get(item.scanSourceId) : null;
          if (!parts) return;
          // (solid models only with the cloud's own piece list: older rooms' models were not checked against the scan)
          const rebuilt = scanObjects.solid ? scanMeshAssetsRef.current.stage2?.pieces?.get(item.scanSourceId) || null : null;
          const pieceFloor = scanFloor && (newScanFloor || isMovedFromScan(item)) && item.dimensions.height >= PIECE_LOW_M ? scanFloor : null;
          const floorBits = pieceFloor?.found.pieceFloor || null;
          // (where it stands and whether it is picked change nothing in it)
          const pieceKey = JSON.stringify([isMovedFromScan(item), item.dimensions, item.scanOrigin, item.scanSourceId, !!rebuilt, !!floorBits, !!pieceFloor?.found.colourChecked, pieceFloor?.cut?.texture.uuid]);
          let piece = keptPieces.get(item.id);
          if (piece && (piece.scan !== built || piece.key !== pieceKey)) piece = null;
          if (!piece) {
            // the scanned bits drawn with a model: not the spikes of wall on its top, nor (moved, or under a new floor)
            // the flat scraps of old floor at its feet
            let extra = scanObjects.extra?.get(item.scanSourceId) || null;
            if (extra) {
              scanObjects.walls ||= scanWalls(chunks, scanObjects.polygon || room.floorPolygon);
              extra = offWallSpikes(chunks, extra, scanObjects.walls);
              if (newScanFloor || isMovedFromScan(item)) extra = offFloorScraps(chunks, extra);
            }
            const group = buildScannedObjectGroup(item, parts, geometries, materials, rebuilt, extra, floorBits, floorBits ? { chunks, found: pieceFloor.found, cut: pieceFloor.cut, odds: pieceFloor.cut ? pieceFloorOdds(rendererRef.current, chunks, pieceFloor.cut, item.scanSourceId, item.dimensions.height, trianglesOf(chunks, [parts])) : null } : null);
            group.renderOrder = 1;
            group.userData.kept = true;
            piece = { scan: built, key: pieceKey, group };
          } else {
            keptPieces.delete(item.id);
          }
          builtPiecesRef.current.set(item.id, piece);
          placeScannedObject(piece.group, item);
          markPicked(piece.group, item, selected === item.id);
          for (const mesh of piece.group.userData.scanned) mesh.material.side = mode === 'first' ? THREE.DoubleSide : THREE.FrontSide;
          const n = crisp ? crisp.ids.indexOf(item.scanSourceId) : -1;
          piece.group.userData.crisp = n >= 0 ? n : undefined;
          if (n < 0) piece.group.children[0].visible = true;
          roomGroup.add(piece.group);
        });
        if (crisp && sceneRef.current) {
          if (crisp.mesh.parent !== sceneRef.current) sceneRef.current.add(crisp.mesh);
          crispRef.current = crisp;
        }
      }
    } else if (ghostForSurfels) {
      roomGroup.add(buildCapturedScanMeshGroup(room.capturedMesh));
    }
    // the crisp furniture (only in Walk) stands behind all of this
    if (crispRef.current && mode === 'first') {
      coverRef.current ||= createCover();
      coverRef.current.setMoving(roomGroup.children.filter(it => it !== builtScanRef.current?.group && it !== builtPatchesRef.current?.group).flatMap(it => (it.userData?.crisp === undefined ? [it] : it.children.slice(1))).concat(builtPatchesRef.current?.flat || []));
      coverRef.current.setStill(stillParts(builtScanRef.current, builtPatchesRef.current));
    }
    if (aheadRef.current && scanObjects) aheadRef.current.work.pieces = piecesAhead({ builtPiecesRef, scanFloorRef, rendererRef, sceneRef, perspCamRef }, scanMeshAssetsRef.current, scanObjects, room.placedProducts);
    if (aheadRef.current && scanObjects) aheadRef.current.work.newFloor = newFloorAhead({ scanFloorRef, builtScanRef, rendererRef, sceneRef, perspCamRef }, scanMeshAssetsRef.current, room);
    // The walls' own light, for painting them: right away when one is painted, else ahead of it
    if (builtScanRef.current) {
      const assets = scanMeshAssetsRef.current;
      const openings = room.scanMesh?.wallOpenings;
      const key = `${outlineKey(room.floorPolygon)}|${room.ceilingHeight}|${JSON.stringify(openings || [])}|${assets.crispUri}`;
      if (wallMapRef.current?.assets !== assets || wallMapRef.current.key !== key) {
        dropWallMap(wallMapRef.current);
        wallMapRef.current = { assets, key, paint: undefined, steps: null };
        wallMapRef.current.steps = wallPaintAhead(wallMapRef.current, { wallPaintRef, rendererRef, builtScanRef, builtPatchesRef, dirtyUntilRef }, room.floorPolygon, room.ceilingHeight, scanObjects, openings);
      }
      const { steps } = wallMapRef.current;
      const painted = !before && room.walls.some(isPainted);
      if (!aheadRef.current || !scanObjects || painted) finish(steps);
      else aheadRef.current.work.paint = steps;
      const light = wallLightAhead(wallMapRef.current, { rendererRef, dirtyUntilRef }, room.ceilingHeight, scanObjects, glowPlaces(room.placedProducts.filter(item => item.kind === 'scanned')));
      if (aheadRef.current && scanObjects) aheadRef.current.work.light = light;
      else if (painted) finish(light);
      // (said in the app: a phone shows no log)
      const failed = painted && (wallMapRef.current.failed || undrawable(rendererRef.current, builtPatchesRef.current?.flat || builtScanRef.current.group.children[0]));
      if (failed) onProblemRef.current?.(`The colour could not be put on the walls (${failed}).`);
    }
    // what was kept and is not shown any more
    if (keptPatches && keptPatches !== builtPatchesRef.current) disposePatches(keptPatches);
    if (keptScan && keptScan !== builtScanRef.current) disposeObject3D(keptScan.group);
    for (const piece of keptPieces.values()) disposeObject3D(piece.group);
    setHasCrisp(!!crispRef.current);
    dirtyUntilRef.current = Date.now() + 1500;
  }, [room, selected, mode, isDark, contextReady, pbrVersion, scanMeshVersion, showScanMesh, hasTexturedScan, hasCapturedMesh, before, floorCustomized, scanLoad]);

  // Clean up animation frame & GPU assets on unmount
  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (roomGroupRef.current) {
        disposeObject3D(roomGroupRef.current);
      }
      scanMeshAssetsRef.current?.dispose();
      scanMeshAssetsRef.current = null;
      disposeScanFloor(scanFloorRef.current);
      scanFloorRef.current = null;
      if (builtPatchesRef.current) disposePatches(builtPatchesRef.current);
      coverRef.current?.dispose();
      wallPaintRef.current?.uWallPalette.value.dispose();
      wallPaintRef.current = null;
      dropWallMap(wallMapRef.current);
      wallMapRef.current = null;
      rendererRef.current?.dispose();
    };
  }, []);
  const handleContextCreate = useCallback(gl => {
    try {
      glRef.current = gl;
      const renderer = createExpoRenderer(gl);
      rendererRef.current = renderer;
      const scene = new THREE.Scene();
      scene.background = new THREE.Color(cameraStateRef.current.isDark ? '#1a2022' : '#edf0ef');
      scene.matrixAutoUpdate = false; // (it stands still, and so need the groups in it: see RigidGroup)
      sceneRef.current = scene;
      const hemi = new THREE.HemisphereLight('#fff8eb', '#8e9c99', 1.85);
      scene.add(hemi);
      const ambient = new THREE.AmbientLight('#ffffff', 0.4);
      scene.add(ambient);
      const dir = new THREE.DirectionalLight('#fffaf0', 1.65);
      dir.position.set(4, 9, 5);
      scene.add(dir);
      if (!wallPaintRef.current) {
        const palTex = new THREE.DataTexture(paletteDataRef.current, 16, 2, THREE.RGBAFormat);
        palTex.colorSpace = THREE.NoColorSpace;
        palTex.flipY = false;
        palTex.minFilter = THREE.NearestFilter;
        palTex.magFilter = THREE.NearestFilter;
        palTex.generateMipmaps = false;
        palTex.needsUpdate = true;
        wallPaintRef.current = { ...createWallPaintUniforms(palTex), ...createSheetUniforms() };
      }
      const roomGroup = new THREE.Group();
      roomGroup.matrixAutoUpdate = false;
      scene.add(roomGroup);
      roomGroupRef.current = roomGroup;
      let lastW = gl.drawingBufferWidth || 1;
      let lastH = Math.max(1, gl.drawingBufferHeight || 1);
      const aspect = lastW / lastH;
      perspCamRef.current = new THREE.PerspectiveCamera(44, aspect, 0.05, 120);
      orthoCamRef.current = new THREE.OrthographicCamera(-4 * aspect, 4 * aspect, 4, -4, 0.1, 80);
      setContextReady(v => v + 1);
      const renderLoop = () => {
        rafRef.current = requestAnimationFrame(renderLoop);
        const state = cameraStateRef.current;
        const pCam = perspCamRef.current;
        const oCam = orthoCamRef.current;
        if (!pCam || !oCam) return;
        const nowMs = Date.now();
        const dt = state.lastFrameMs ? Math.min(0.05, (nowMs - state.lastFrameMs) / 1000) : 0.016;
        state.lastFrameMs = nowMs;
        // keyboard (web): held keys move the view every frame, so it is drawn while they are down
        const keys = keysRef.current;
        if (keys.size) {
          dirtyUntilRef.current = Math.max(dirtyUntilRef.current, nowMs + 300);
          const k = c => (keys.has(c) ? 1 : 0);
          const fwd = k('KeyW') - k('KeyS') + (state.mode === 'first' ? k('ArrowUp') - k('ArrowDown') : 0);
          const side = k('KeyD') - k('KeyA');
          const turn = k('KeyE') - k('KeyQ') + k('ArrowRight') - k('ArrowLeft');
          const fast = keys.has('ShiftLeft') || keys.has('ShiftRight') ? 2 : 1;
          if (state.mode === 'first') {
            const m = Math.hypot(side, fwd) || 1;
            state.joyX = side / m;
            state.joyY = fwd / m;
            state.joyBoost = fast;
            state.fpTargetYaw -= turn * 1.8 * dt;
          } else {
            // dollhouse and top down: W/S/A/D (and the arrows, from above) move the view, Q/E (arrows in the dollhouse) turn it
            const yaw = state.mode === 'top' ? 0 : state.orbitYaw;
            const f = fwd + (state.mode === 'top' ? k('ArrowUp') - k('ArrowDown') : 0);
            const s = side + (state.mode === 'top' ? k('ArrowRight') - k('ArrowLeft') : 0);
            const step = 2.2 * fast * dt;
            const lim = Math.max(1.5, state.extent * 0.6);
            state.panX = Math.max(-lim, Math.min(lim, (state.panX || 0) + (Math.cos(yaw) * s - Math.sin(yaw) * f) * step));
            state.panZ = Math.max(-lim, Math.min(lim, (state.panZ || 0) + (-Math.sin(yaw) * s - Math.cos(yaw) * f) * step));
            if (state.mode !== 'top') state.orbitYaw -= (k('KeyE') - k('KeyQ') + k('ArrowRight') - k('ArrowLeft')) * 1.6 * dt;
          }
        } else if (state.joyBoost) {
          state.joyX = 0;
          state.joyY = 0;
          state.joyBoost = 0;
        }
        const viewX = state.centerX + (state.panX || 0);
        const viewZ = state.centerZ + (state.panZ || 0);
        const w = surfaceRef.current?.w || gl.drawingBufferWidth || 1;
        const h = surfaceRef.current?.h || Math.max(1, gl.drawingBufferHeight || 1);
        if (w !== lastW || h !== lastH) {
          renderer.setSize(w, h, false);
          // (the phone makes the new drawing surface about now)
          dirtyUntilRef.current = Math.max(dirtyUntilRef.current, nowMs + 1500);
          lastW = w;
          lastH = h;
        }
        const currentAspect = w / h;
        let activeCamera = pCam;
        if (state.mode === 'top') {
          const half = Math.max(2.2, state.extent * 0.62) / state.orthoZoom;
          oCam.left = -half * currentAspect;
          oCam.right = half * currentAspect;
          oCam.top = half;
          oCam.bottom = -half;
          oCam.position.set(viewX, 20, viewZ + 0.001);
          oCam.lookAt(viewX, 0, viewZ);
          oCam.updateProjectionMatrix();
          activeCamera = oCam;
          wallCutawayEntriesRef.current.forEach(entry => {
            entry.material.opacity = state.ghostForSurfels ? 0.16 : 1;
            entry.material.depthWrite = !state.ghostForSurfels;
          });
        } else if (state.mode === 'first') {
          const jMag = Math.hypot(state.joyX, state.joyY);
          if (jMag > 0.06) {
            const norm = Math.min(1, (jMag - 0.06) / 0.94);
            const curve = norm * norm;
            const ux = state.joyX / jMag;
            const uz = state.joyY / jMag;
            const speed = 2.15 * curve * dt * (state.joyBoost || 1);
            const dx = (Math.cos(state.fpTargetYaw) * ux - Math.sin(state.fpTargetYaw) * uz) * speed;
            const dz = (-Math.sin(state.fpTargetYaw) * ux - Math.cos(state.fpTargetYaw) * uz) * speed;
            const stepped = clampWalkStep(
              state.fpTargetX,
              state.fpTargetZ,
              state.fpTargetX + dx,
              state.fpTargetZ + dz,
              walkPolyRef.current,
              roomRef.current,
              state.showingTexturedScan,
              0.28
            );
            state.fpTargetX = stepped.x;
            state.fpTargetZ = stepped.z;
          }
          const maxH = Math.max(1.35, state.ceilingHeight - 0.30);
          state.fpTargetY = Math.max(0.65, Math.min(maxH, state.fpTargetY));
          const posAlpha = 1 - Math.exp(-12 * dt);
          const lookAlpha = 1 - Math.exp(-16 * dt);
          state.fpX += (state.fpTargetX - state.fpX) * posAlpha;
          state.fpY += (state.fpTargetY - state.fpY) * posAlpha;
          state.fpZ += (state.fpTargetZ - state.fpZ) * posAlpha;
          state.fpYaw += (state.fpTargetYaw - state.fpYaw) * lookAlpha;
          state.fpPitch += (state.fpTargetPitch - state.fpPitch) * lookAlpha;
          pCam.fov = 66;
          pCam.aspect = currentAspect;
          pCam.position.set(state.fpX, Math.min(state.fpY, state.ceilingHeight - 0.25), state.fpZ);
          pCam.rotation.order = 'YXZ';
          pCam.rotation.set(state.fpPitch, state.fpYaw, 0);
          pCam.updateProjectionMatrix();
          activeCamera = pCam;
          wallCutawayEntriesRef.current.forEach(entry => {
            entry.material.opacity = state.ghostForSurfels ? 0.16 : 1;
            entry.material.depthWrite = !state.ghostForSurfels;
          });
        } else {
          pCam.fov = 42;
          pCam.aspect = currentAspect;
          const radius = Math.max(4.4, state.extent * 1.38) * state.orbitDist;
          const targetY = state.ceilingHeight * 0.36;
          pCam.position.set(viewX + radius * Math.cos(state.orbitPitch) * Math.sin(state.orbitYaw), targetY + radius * Math.sin(state.orbitPitch), viewZ + radius * Math.cos(state.orbitPitch) * Math.cos(state.orbitYaw));
          pCam.lookAt(viewX, targetY, viewZ);
          pCam.updateProjectionMatrix();
          activeCamera = pCam;

          // Dollhouse cutaway: walls facing away from camera become translucent (or all walls when surfel cloud is active)
          wallCutawayEntriesRef.current.forEach(entry => {
            if (state.ghostForSurfels) {
              entry.material.opacity = 0.16;
              entry.material.depthWrite = false;
            } else {
              const dot = entry.nx * (pCam.position.x - entry.midX) + entry.nz * (pCam.position.z - entry.midZ);
              const hide = dot < 0;
              entry.material.opacity = hide ? 0.22 : 1;
              entry.material.depthWrite = !hide;
            }
          });
        }
        // same view and nothing changed: nothing to draw (and once a second anyway, for what loads in the background)
        activeCamera.updateMatrixWorld();
        if (crispRef.current && roomGroupRef.current && updateCrisp(crispRef.current, roomGroupRef.current, activeCamera, state.mode === 'first' && !crispOffRef.current)) dirtyUntilRef.current = Math.max(dirtyUntilRef.current, nowMs + 100);
        if (pendingCutRef.current) {
          const pending = pendingCutRef.current;
          let done = true;
          try {
            done = workOnCut(pending);
          } catch {
            // (the room stays cut as it was)
          }
          if (done) {
            pendingCutRef.current = null;
            if (coverRef.current && crispRef.current && state.mode === 'first') coverRef.current.setStill(stillParts(pending.built, builtPatchesRef.current));
            dirtyUntilRef.current = Math.max(dirtyUntilRef.current, nowMs + 300);
          }
        }
        const view = activeCamera.matrixWorld.elements.join() + activeCamera.projectionMatrix.elements.join();
        if (view === state.lastView && nowMs > dirtyUntilRef.current && nowMs - (state.lastDrawMs || 0) < 1000) {
          if (!touchedRef.current && nowMs - (state.lastDrawMs || 0) > 200) workAhead(aheadRef.current?.work);
          return;
        }
        state.lastView = view;
        state.lastDrawMs = nowMs;
        if (wallPaintRef.current) wallPaintRef.current.uWallGlow.value = Math.max(0, 1 - (nowMs - wallPickedAtRef.current) / 900);
        const crispShown = !!crispRef.current?.mesh.visible;
        for (const still of [builtScanRef.current, builtPatchesRef.current]) if (still) showInView(still.group, activeCamera);
        if (crispShown) {
          scene.updateMatrixWorld();
          crispRef.current.draw(renderer, coverRef.current?.scene, activeCamera, nowMs);
        }
        // (a turned phone draws on a new surface, which three.js does not know of)
        if (Platform.OS !== 'web') gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        renderer.render(scene, activeCamera);
        const st = statsRef.current;
        st.frames += 1;
        if (!st.t0) st.t0 = nowMs;
        if (nowMs - st.t0 >= 1000) {
          if (debugOnRef.current) {
            const info = renderer.info;
            const heap = global.HermesInternal?.getInstrumentedStats?.()?.js_heapSize;
            const pieces = roomGroupRef.current ? roomGroupRef.current.children.filter(c => c.userData?.isObject).length : 0;
            setDebugStats({
              fps: Math.round(st.frames * 1000 / (nowMs - st.t0)),
              tris: info.render.triangles,
              calls: info.render.calls,
              geos: info.memory.geometries,
              tex: info.memory.textures,
              heapMb: heap ? Math.round(heap / 1048576) : null,
              pieces
            });
          }
          st.frames = 0;
          st.t0 = nowMs;
        }
        gl.endFrameEXP();
        // (wait for the phone to be done with this frame: frames piling up would show every move late)
        if (crispShown) gl.flushEXP?.();
      };
      renderLoop();
    } catch {
      setGlError(true);
    }
  }, []);
  function getActiveCamera() {
    return cameraStateRef.current.mode === 'top' ? orthoCamRef.current : perspCamRef.current;
  }
  function screenToFloorPoint(locX, locY) {
    const cam = getActiveCamera();
    if (!cam || size.width <= 0 || size.height <= 0) return null;
    const ndc = new THREE.Vector2(locX / size.width * 2 - 1, -(locY / size.height) * 2 + 1);
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, cam);
    const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const hit = new THREE.Vector3();
    return raycaster.ray.intersectPlane(floorPlane, hit) ? hit : null;
  }
  function raycastSelectId(locX, locY) {
    const cam = getActiveCamera();
    const group = roomGroupRef.current;
    if (!cam || !group || size.width <= 0 || size.height <= 0) return null;
    const ndc = new THREE.Vector2(locX / size.width * 2 - 1, -(locY / size.height) * 2 + 1);
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, cam);
    const hits = hitsAlong(raycaster.ray, group.children);
    for (const hit of hits) {
      if (hit.object.userData?.isBackingShell) continue;
      if (hit.object.userData?.isScanKeyframe || hit.object.userData?.isFlatWall) {
        // (by where it was hit: the scan's own marks miss much of the walls)
        if (hit.point.y < 0.08) return 'floor';
        const wall = hit.point.y < room.ceilingHeight - 0.06 ? wallAt(wallMapRef.current?.frames || wallFrames(room.floorPolygon), hit.point, wallMapRef.current?.paint) : -1;
        if (wall >= 0 && room.walls[wall]) return room.walls[wall].id;
        if (hit.object.userData.wallIndices?.[hit.corner] < -1.5) return 'floor';
        continue;
      }
      const id = hit.object.userData?.selectId;
      if (id) return id;
    }
    for (const hit of hits) {
      if (!hit.object.userData?.isBackingShell) continue;
      const id = hit.object.userData.selectIdAt ? hit.object.userData.selectIdAt(hit.corner) : hit.object.userData.selectId;
      if (id) return id;
    }
    return null;
  }
  // Only the pieces and furniture are tested (the room scan is hundreds of thousands of triangles: too slow per touch)
  function pickObjectId(locX, locY) {
    const cam = getActiveCamera();
    const group = roomGroupRef.current;
    if (!cam || !group || size.width <= 0 || size.height <= 0) return null;
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(new THREE.Vector2(locX / size.width * 2 - 1, -(locY / size.height) * 2 + 1), cam);
    const hits = hitsAlong(raycaster.ray, group.children.filter(c => c.userData?.isObject));
    for (const hit of hits) {
      let o = hit.object;
      while (o && !o.userData?.isObject) o = o.parent;
      if (o?.userData?.selectId) return o.userData.selectId;
    }
    return null;
  }
  function beginCanvasDrag(pageX, pageY, locationX, locationY) {
    markDirty();
    touchedRef.current = true;
    const g = gestureRef.current;
    g.startX = pageX;
    g.startY = pageY;
    g.moved = false;
    g.dragObjectId = null;
    g.dragObjectMesh = null;
    g.latestPos = null;
    g.latestRot = null;
    g.twistId = null;
    g.walls = null;
    g.lastPageX = pageX;
    g.lastPageY = pageY;
    // a piece under the finger is moved (top-down view always, the other views with Pieces on); else the camera turns
    if (!before && (mode === 'top' || piecesMode)) {
      const hitId = mode === 'top' ? raycastSelectId(locationX, locationY) : pickObjectId(locationX, locationY);
      const hitObj = room.placedProducts.find(o => o.id === hitId);
      if (hitObj) {
        onSelect(hitObj.id);
        const floorHit = screenToFloorPoint(locationX, locationY);
        g.dragObjectId = hitObj.id;
        g.dragOffsetX = floorHit ? hitObj.position.x - floorHit.x : 0;
        g.dragOffsetZ = floorHit ? hitObj.position.z - floorHit.z : 0;
        g.dragObjectMesh = roomGroupRef.current?.children.find(child => child.userData?.selectId === hitObj.id) || null;
        g.startRotation = hitObj.rotation || 0;
        g.meshStartRotY = g.dragObjectMesh ? g.dragObjectMesh.rotation.y : 0;
        // small things that lay with it are shown going along
        g.joined = (hitObj.kind === 'scanned' ? joinedPieces(hitObj, room.placedProducts) : []).map(item => ({
          item,
          from: hitObj,
          mesh: roomGroupRef.current?.children.find(child => child.userData?.selectId === item.id)
        })).filter(j => j.mesh);
        g.walls = hitObj.kind === 'scanned' ? startWallStop(hitObj) : null;
        return;
      }
    }
    if (mode === 'orbit') {
      g.startYaw = cameraStateRef.current.orbitYaw;
      g.startPitch = cameraStateRef.current.orbitPitch;
    } else if (mode === 'first') {
      g.startYaw = cameraStateRef.current.fpTargetYaw;
      g.startPitch = cameraStateRef.current.fpTargetPitch;
    }
  }
  function updateCanvasDrag(pageX, pageY, locationX, locationY) {
    markDirty();
    const g = gestureRef.current;
    const dx = pageX - g.startX;
    const dy = pageY - g.startY;
    // (a finger that taps slides a little)
    if (Math.hypot(dx, dy) > 10) g.moved = true;
    g.lastPageX = pageX;
    g.lastPageY = pageY;
    if (g.dragObjectId) {
      dragObjectTo(locationX, locationY);
    } else if (mode === 'orbit') {
      cameraStateRef.current.orbitYaw = g.startYaw - dx * 0.008;
      cameraStateRef.current.orbitPitch = Math.max(0.16, Math.min(1.38, g.startPitch + dy * 0.006));
    } else if (mode === 'first') {
      cameraStateRef.current.fpTargetYaw = g.startYaw - dx * 0.0055;
      cameraStateRef.current.fpTargetPitch = Math.max(-0.92, Math.min(0.92, g.startPitch - dy * 0.0045));
    }
  }
  // The walls a dragged scanned piece stops at: the scan's outline with each wall where its scanned surface is (worked
  // out once per cut), and the piece's outline on the floor (from what is drawn of it) with what lies with it
  function startWallStop(hitObj) {
    const so = scanObjectsRef.current;
    const chunks = scanMeshAssetsRef.current?.chunks;
    if (!so || !chunks || !so.polygon?.length) return null;
    try {
      if (!so.outline && aheadRef.current?.scanObjects === so) workAhead(aheadRef.current.work, 'walls');
      if (!so.outline) so.outline = dragOutline(so.polygon, chunks, so);
      const outline = o => outlineOfPiece(roomGroupRef.current?.children.find(child => child.userData?.selectId === o.id), o);
      // (copies: the room's own pieces change only when the piece is let go)
      const items = room.placedProducts.map(o => ({ ...o, position: { ...o.position } }));
      const item = items.find(o => o.id === hitObj.id);
      const check = roomCheck(item, items, outline, so.outline);
      return { check, poly: so.outline, from: { position: { ...item.position }, rotation: item.rotation }, start: new Map(check.parts.map(([o]) => [o.id, { ...o, position: { ...o.position } }])) };
    } catch {
      return null;
    }
  }
  function dragObjectTo(locationX, locationY) {
    const g = gestureRef.current;
    {
      const obj = room.placedProducts.find(o => o.id === g.dragObjectId);
      const floorHit = screenToFloorPoint(locationX, locationY);
      if (!obj || !floorHit) return;
      let nextX = floorHit.x + g.dragOffsetX;
      let nextZ = floorHit.z + g.dragOffsetZ;
      if (snap) {
        nextX = Math.round(nextX * 10) / 10;
        nextZ = Math.round(nextZ * 10) / 10;
      }
      if (snapWall) {
        let best = null;
        const sign = signedArea(room.floorPolygon) > 0 ? 1 : -1;
        for (const w of room.walls) {
          const wdx = w.end.x - w.start.x;
          const wdz = w.end.z - w.start.z;
          const len = Math.hypot(wdx, wdz) || 1;
          const t = Math.max(0, Math.min(1, ((nextX - w.start.x) * wdx + (nextZ - w.start.z) * wdz) / (len * len)));
          const px = w.start.x + t * wdx;
          const pz = w.start.z + t * wdz;
          const dist = Math.hypot(nextX - px, nextZ - pz);
          if (!best || dist < best.d) {
            const offset = Math.max(obj.dimensions.width, obj.dimensions.depth) / 2 + 0.03;
            best = {
              d: dist,
              x: px - wdz / len * sign * offset,
              z: pz + wdx / len * sign * offset
            };
          }
        }
        if (best && best.d < 0.65) {
          nextX = Math.round(best.x * 100) / 100;
          nextZ = Math.round(best.z * 100) / 100;
        }
      }
      if (g.walls) {
        // a scanned piece goes where the finger goes and stops at the walls (what lies with it too)
        const w = g.walls;
        const item = w.check.parts[0][0];
        const before = { position: { ...item.position }, rotation: item.rotation };
        item.position = { ...item.position, x: nextX, z: nextZ };
        for (const [o] of w.check.parts.slice(1)) {
          const at = carried(w.start.get(o.id), w.from, item);
          o.position = { ...o.position, x: at.x, z: at.z };
        }
        keepInRoom(item, before, w.check, Math.hypot(item.position.x - w.from.position.x, item.position.z - w.from.position.z), w.poly);
        g.latestPos = { ...obj.position, x: item.position.x, z: item.position.z };
        if (g.dragObjectMesh) {
          g.dragObjectMesh.position.set(g.latestPos.x, g.latestPos.y, g.latestPos.z);
          for (const { item: j, mesh } of g.joined || []) {
            const o = w.check.parts.find(([q]) => q.id === j.id)?.[0];
            if (o) mesh.position.set(o.position.x, j.position.y, o.position.z);
          }
        }
        return;
      }
      const candidatePos = {
        ...obj.position,
        x: nextX,
        z: nextZ
      };
      const fits = obj.kind === 'scanned' ? scannedPlacementValid : placementValid;
      if (fits({
        ...obj,
        position: candidatePos
      }, room.floorPolygon)) {
        g.latestPos = candidatePos;
        if (g.dragObjectMesh) {
          g.dragObjectMesh.position.set(candidatePos.x, candidatePos.y, candidatePos.z);
          showJoined();
        }
      }
    }
  }
  function showJoined() {
    const g = gestureRef.current;
    if (!g.dragObjectMesh) return;
    for (const { item, from, mesh } of g.joined || []) {
      const at = carried(item, from, { position: g.dragObjectMesh.position, rotation: from.rotation + g.dragObjectMesh.rotation.y - g.meshStartRotY });
      mesh.position.set(at.x, item.position.y, at.z);
      mesh.rotation.y = at.rotation - item.scanOrigin.rotation;
    }
  }
  function endCanvasDrag(locationX, locationY) {
    markDirty();
    touchedRef.current = false;
    const g = gestureRef.current;
    if (g.dragObjectId && (g.latestPos || g.latestRot !== null)) {
      const obj = room.placedProducts.find(o => o.id === g.dragObjectId);
      if (obj) onMoveObject(g.dragObjectId, g.latestPos || obj.position, g.latestRot !== null ? g.latestRot : undefined);
    } else if (!g.moved) {
      const hitId = raycastSelectId(locationX, locationY);
      if (hitId) onSelect(hitId);
    }
    g.dragObjectId = null;
    g.dragObjectMesh = null;
    g.latestPos = null;
    g.latestRot = null;
    g.twistId = null;
  }
  function handleCanvasTouchStart(event) {
    const changed = event.nativeEvent.changedTouches || [];
    const g = gestureRef.current;
    if (lookTouchIdRef.current !== null) {
      // a second finger while a piece is held: twist to turn it
      if (!g.dragObjectId || g.twistId !== null) return;
      const t2 = changed.find(t => t.identifier !== lookTouchIdRef.current && t.identifier !== joyTouchIdRef.current && t.identifier !== elevTouchIdRef.current);
      if (!t2) return;
      g.twistId = t2.identifier;
      g.twistStart = Math.atan2(t2.pageY - g.lastPageY, t2.pageX - g.lastPageX);
      g.twistBaseRot = g.latestRot !== null ? g.latestRot : g.startRotation;
      g.twistBaseMeshRot = g.dragObjectMesh ? g.dragObjectMesh.rotation.y : 0;
      return;
    }
    const touch = changed.find(t => t.identifier !== joyTouchIdRef.current && t.identifier !== elevTouchIdRef.current);
    if (!touch) return;
    lookTouchIdRef.current = touch.identifier;
    beginCanvasDrag(touch.pageX, touch.pageY, touch.locationX, touch.locationY);
  }
  function handleCanvasTouchMove(event) {
    if (lookTouchIdRef.current === null) return;
    const touches = event.nativeEvent.touches || event.nativeEvent.changedTouches || [];
    const touch = touches.find(t => t.identifier === lookTouchIdRef.current);
    if (!touch) return;
    const g = gestureRef.current;
    const t2 = g.twistId !== null ? touches.find(t => t.identifier === g.twistId) : null;
    if (t2 && g.dragObjectId) {
      // turned like a dial: clockwise on screen turns it clockwise seen from above
      let d = Math.atan2(t2.pageY - touch.pageY, t2.pageX - touch.pageX) - g.twistStart;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      g.latestRot = g.twistBaseRot - d;
      markDirty();
      if (g.dragObjectMesh) g.dragObjectMesh.rotation.y = g.twistBaseMeshRot - d;
      showJoined();
      g.moved = true;
      return;
    }
    updateCanvasDrag(touch.pageX, touch.pageY, touch.locationX, touch.locationY);
  }
  function handleCanvasTouchEnd(event) {
    if (lookTouchIdRef.current === null) return;
    const changed = event.nativeEvent.changedTouches || [];
    const g = gestureRef.current;
    if (g.twistId !== null && changed.some(t => t.identifier === g.twistId)) {
      // the held finger slides the piece on
      g.twistId = null;
    }
    const touch = changed.find(t => t.identifier === lookTouchIdRef.current);
    if (!touch) return;
    lookTouchIdRef.current = null;
    endCanvasDrag(touch.locationX, touch.locationY);
  }
  function handleResponderGrant(event) {
    const n = event.nativeEvent;
    beginCanvasDrag(n.pageX, n.pageY, n.locationX, n.locationY);
  }
  function handleResponderMove(event) {
    const n = event.nativeEvent;
    updateCanvasDrag(n.pageX, n.pageY, n.locationX, n.locationY);
  }
  function handleResponderRelease(event) {
    const n = event.nativeEvent;
    endCanvasDrag(n.locationX, n.locationY);
  }
  function resetCamera() {
    const cam = cameraStateRef.current;
    const safeStart = findSafeInteriorPoint(walkPolyRef.current, roomRef.current, cam.showingTexturedScan, defaultFpStart);
    cam.orbitYaw = 0.72;
    cam.orbitPitch = 0.56;
    cam.orbitDist = 1.0;
    cam.orthoZoom = 1.0;
    cam.fpTargetX = safeStart.x;
    cam.fpTargetY = defaultEyeY;
    cam.fpTargetZ = safeStart.z;
    cam.fpTargetYaw = defaultFpYaw;
    cam.fpTargetPitch = -0.06;
    cam.fpX = safeStart.x;
    cam.fpY = defaultEyeY;
    cam.fpZ = safeStart.z;
    cam.fpYaw = defaultFpYaw;
    cam.fpPitch = -0.06;
    cam.joyX = 0;
    cam.joyY = 0;
    cam.panX = 0;
    cam.panZ = 0;
    joyTouchIdRef.current = null;
    lookTouchIdRef.current = null;
    elevTouchIdRef.current = null;
    setElevHeight(defaultEyeY);
    setElevDragging(false);
    setJoyActive(false);
    setJoyKnob({
      x: 0,
      y: 0
    });
  }
  function adjustZoom(delta) {
    if (mode === 'top') {
      cameraStateRef.current.orthoZoom = Math.max(0.55, Math.min(2.5, cameraStateRef.current.orthoZoom + delta * 0.2));
    } else {
      cameraStateRef.current.orbitDist = Math.max(0.55, Math.min(1.9, cameraStateRef.current.orbitDist - delta * 0.14));
    }
  }
  function beginJoystick(pageX, pageY) {
    joyOriginRef.current = {
      x: pageX,
      y: pageY
    };
    setJoyActive(true);
  }
  function updateJoystick(pageX, pageY) {
    const maxR = 40;
    let dx = pageX - joyOriginRef.current.x;
    let dy = pageY - joyOriginRef.current.y;
    const mag = Math.hypot(dx, dy);
    if (mag > maxR) {
      dx = dx / mag * maxR;
      dy = dy / mag * maxR;
    }
    cameraStateRef.current.joyX = dx / maxR;
    cameraStateRef.current.joyY = -dy / maxR;
    setJoyKnob({
      x: dx,
      y: dy
    });
  }
  function endJoystick() {
    cameraStateRef.current.joyX = 0;
    cameraStateRef.current.joyY = 0;
    setJoyActive(false);
    setJoyKnob({
      x: 0,
      y: 0
    });
  }
  function handleJoyTouchStart(event) {
    if (joyTouchIdRef.current !== null) return;
    const touch = event.nativeEvent.changedTouches?.[0];
    if (!touch) return;
    joyTouchIdRef.current = touch.identifier;
    beginJoystick(touch.pageX, touch.pageY);
  }
  function handleJoyTouchMove(event) {
    if (joyTouchIdRef.current === null) return;
    const touches = event.nativeEvent.touches || event.nativeEvent.changedTouches || [];
    const touch = touches.find(t => t.identifier === joyTouchIdRef.current);
    if (!touch) return;
    updateJoystick(touch.pageX, touch.pageY);
  }
  function handleJoyTouchEnd(event) {
    if (joyTouchIdRef.current === null) return;
    const changed = event.nativeEvent.changedTouches || [];
    if (!changed.some(t => t.identifier === joyTouchIdRef.current)) return;
    joyTouchIdRef.current = null;
    endJoystick();
  }
  function handleJoystickGrant(event) {
    beginJoystick(event.nativeEvent.pageX, event.nativeEvent.pageY);
  }
  function handleJoystickMove(event) {
    updateJoystick(event.nativeEvent.pageX, event.nativeEvent.pageY);
  }
  function applyEyeHeight(nextH) {
    const clamped = Math.max(minEyeY, Math.min(maxEyeY, nextH));
    cameraStateRef.current.fpTargetY = clamped;
    setElevHeight(clamped);
    return clamped;
  }
  function beginElevation(pageY, locationY) {
    const now = Date.now();
    if (now - elevLastTapRef.current < 280) {
      elevLastTapRef.current = 0;
      const snapped = applyEyeHeight(defaultEyeY);
      elevOriginRef.current = {
        pageY,
        startHeight: snapped
      };
      setElevDragging(true);
      return;
    }
    elevLastTapRef.current = now;
    let startH = elevHeight;
    if (typeof locationY === 'number') {
      const localY = Math.max(0, Math.min(elevTrackLen, locationY - 16));
      const norm = 1 - localY / elevTrackLen;
      startH = applyEyeHeight(minEyeY + norm * (maxEyeY - minEyeY));
    }
    elevOriginRef.current = {
      pageY,
      startHeight: startH
    };
    setElevDragging(true);
  }
  function updateElevation(pageY) {
    const dy = pageY - elevOriginRef.current.pageY;
    const nextH = elevOriginRef.current.startHeight - (dy / elevTrackLen) * (maxEyeY - minEyeY);
    applyEyeHeight(nextH);
  }
  function endElevation() {
    setElevDragging(false);
  }
  function handleElevTouchStart(event) {
    if (elevTouchIdRef.current !== null) return;
    const touch = event.nativeEvent.changedTouches?.[0];
    if (!touch) return;
    elevTouchIdRef.current = touch.identifier;
    beginElevation(touch.pageY, touch.locationY);
  }
  function handleElevTouchMove(event) {
    if (elevTouchIdRef.current === null) return;
    const touches = event.nativeEvent.touches || event.nativeEvent.changedTouches || [];
    const touch = touches.find(t => t.identifier === elevTouchIdRef.current);
    if (!touch) return;
    updateElevation(touch.pageY);
  }
  function handleElevTouchEnd(event) {
    if (elevTouchIdRef.current === null) return;
    const changed = event.nativeEvent.changedTouches || [];
    if (!changed.some(t => t.identifier === elevTouchIdRef.current)) return;
    elevTouchIdRef.current = null;
    endElevation();
  }
  function handleElevGrant(event) {
    beginElevation(event.nativeEvent.pageY, event.nativeEvent.locationY);
  }
  function handleElevMove(event) {
    updateElevation(event.nativeEvent.pageY);
  }
  function handleLayout(event) {
    const {
      width,
      height
    } = event.nativeEvent.layout;
    if (!(width > 0 && height > 0)) return;
    if (Platform.OS !== 'web') surfaceRef.current = { w: Math.round(width * PixelRatio.get()), h: Math.round(height * PixelRatio.get()) };
    setSize({
      width,
      height
    });
  }
  const canvasTouchHandlers = Platform.OS === 'web' ? {
    onStartShouldSetResponder: () => true,
    onMoveShouldSetResponder: () => true,
    onResponderGrant: handleResponderGrant,
    onResponderMove: handleResponderMove,
    onResponderRelease: handleResponderRelease,
    onResponderTerminate: handleResponderRelease
  } : {
    onTouchStart: handleCanvasTouchStart,
    onTouchMove: handleCanvasTouchMove,
    onTouchEnd: handleCanvasTouchEnd,
    onTouchCancel: handleCanvasTouchEnd
  };
  const joyTouchHandlers = Platform.OS === 'web' ? {
    onStartShouldSetResponder: () => true,
    onMoveShouldSetResponder: () => true,
    onResponderGrant: handleJoystickGrant,
    onResponderMove: handleJoystickMove,
    onResponderRelease: endJoystick,
    onResponderTerminate: endJoystick
  } : {
    onTouchStart: handleJoyTouchStart,
    onTouchMove: handleJoyTouchMove,
    onTouchEnd: handleJoyTouchEnd,
    onTouchCancel: handleJoyTouchEnd
  };
  const elevTouchHandlers = Platform.OS === 'web' ? {
    onStartShouldSetResponder: () => true,
    onMoveShouldSetResponder: () => true,
    onResponderGrant: handleElevGrant,
    onResponderMove: handleElevMove,
    onResponderRelease: endElevation,
    onResponderTerminate: endElevation
  } : {
    onTouchStart: handleElevTouchStart,
    onTouchMove: handleElevTouchMove,
    onTouchEnd: handleElevTouchEnd,
    onTouchCancel: handleElevTouchEnd
  };
  const elevSpan = Math.max(0.1, maxEyeY - minEyeY);
  const elevNorm = Math.max(0, Math.min(1, (elevHeight - minEyeY) / elevSpan));
  const elevDefaultNorm = Math.max(0, Math.min(1, (defaultEyeY - minEyeY) / elevSpan));
  const hintText = piecesMode && !before ? 'Drag a piece' : mode === 'first' ? 'Drag to look around' : mode === 'top' ? 'Drag to pan' : 'Drag to orbit';
  useEffect(() => {
    const timer = setTimeout(() => setHintRead(hintText), 6000);
    return () => clearTimeout(timer);
  }, [hintText]);
  const elevThumbTop = (1 - elevNorm) * elevTrackLen;
  const elevEyeTickTop = (1 - elevDefaultNorm) * elevTrackLen;
  return <View style={[styles.container, fullScreen ? styles.containerFullScreen : {
    height: hasTexturedScan ? 330 : 290,
    borderBottomColor: colors.line
  }]}>
      <View style={styles.canvasWrap} onLayout={handleLayout} {...canvasTouchHandlers}>
        {glError ? <View style={[styles.fallbackBox, {
        backgroundColor: colors.surface
      }]}>
            <Text style={[styles.fallbackText, {
          color: colors.muted
        }]}>
              3D graphics context unavailable on this device.
            </Text>
          </View> : <GLView style={styles.glView} msaaSamples={Platform.OS === 'ios' ? 4 : 0} onContextCreate={handleContextCreate} />}
      </View>

      {/* Top row: the view modes on the left; Move and a labelled menu (⋯) on the right */}
      {(!controlsHidden || wideHud) && <View pointerEvents="box-none" style={[styles.topOverlay, {
      top: topOffset,
      left: sideLeft,
      right: sideRight
    }]}>
        {wideHud && hudMinimal && wideRow.left}
        {!hudMinimal ? <View pointerEvents="box-none" style={styles.topLeft}>
            {wideHud && wideRow.left}
            <GlassSurface tintColor={hudGlassTint} style={styles.modePill}>
              {[['orbit', 'Dollhouse', 'cube-outline'], ['top', 'Top down', 'map-outline'], ['first', 'Walk', 'walk-outline']].map(([id, label, icon]) => {
              const active = mode === id;
              return <Pressable key={id} hitSlop={4} onPress={() => onModeChange(id)} accessibilityLabel={`${label} view`} style={[styles.modeBtn, compactModes && styles.modeBtnCompact, wideHud && styles.modeBtnIcon, active && {
                backgroundColor: colors.accent
              }]}>
                    {(!compactModes || wideHud) && <Ionicons name={icon} size={wideHud ? 17 : 14} color={active ? colors.onAccent : colors.ink} />}
                    {!wideHud && <Text style={[styles.modeBtnText, {
                  color: active ? colors.onAccent : colors.ink
                }]}>
                      {label}
                    </Text>}
                  </Pressable>;
            })}
            </GlassSurface>
          </View> : <View />}

        {wideHud && !hudMinimal && wideRow.middle}

        <View pointerEvents="box-none" style={[styles.topRight, wideHud && { marginLeft: 0 }]}>
          {wideHud && !hudMinimal && wideRow.right}
          {!hudMinimal && !before && <GlassSurface interactive tintColor={hudGlassTint} style={[styles.moveChip, wideHud && styles.roundWide, piecesMode && {
          backgroundColor: colors.accent
        }]}>
              <Pressable hitSlop={4} onPress={() => setPiecesMode(v => !v)} accessibilityLabel={piecesMode ? 'Stop moving pieces' : 'Move pieces'} style={[styles.moveChipBtn, compactModes && {
              paddingHorizontal: 11
            }, wideHud && styles.roundWide]}>
                <Ionicons name="move" size={wideHud ? 17 : 15} color={piecesMode ? colors.onAccent : colors.ink} />
                {!wideHud && <Text style={[styles.modeBtnText, {
              color: piecesMode ? colors.onAccent : colors.ink
            }]}>Move</Text>}
              </Pressable>
            </GlassSurface>}
          <GlassSurface interactive tintColor={hudGlassTint} style={[styles.roundBtn, wideHud && styles.roundWide]}>
            <Pressable hitSlop={4} onPress={() => hudMinimal ? setHudMinimal(false) : setMenuOpen(v => !v)} accessibilityLabel={hudMinimal ? 'Show the controls' : 'More view options'} style={[styles.roundBtnInner, wideHud && styles.roundWide]}>
              <Ionicons name={hudMinimal ? 'eye-outline' : 'ellipsis-horizontal'} size={19} color={colors.ink} />
            </Pressable>
          </GlassSurface>
        </View>
      </View>}

      {showScanMesh && hasTexturedScan && (scanLoad === 'loading' || scanLoad === 'failed') && <View pointerEvents="none" style={styles.scanLoadBox}>
          <Text style={styles.debugText}>
            {scanLoad === 'loading' ? 'Loading the 3D room…' : 'The 3D room could not be loaded: showing a rough preview'}
          </Text>
        </View>}
      {debugOn && <View pointerEvents="none" style={[styles.debugBox, {
      top: topOffset + 52
    }]}>
          <Text style={styles.debugText}>
            {debugStats ? `${debugStats.fps} fps · ${debugStats.pieces} pieces · ${(debugStats.tris / 1000).toFixed(0)}k tris · ${debugStats.calls} draws\n${debugStats.geos} meshes · ${debugStats.tex} textures${debugStats.heapMb !== null ? ` · JS ${debugStats.heapMb} MB` : ''}` : 'measuring…'}
          </Text>
        </View>}

      {/* Polycam-Style Walk Thumbstick + Vertical Eye-Height Scrubber */}
      {mode === 'first' && (!controlsHidden || wideHud) && <>
          <View style={[styles.joyWrap, wideHud && {
        left: sideLeft
      }, {
        bottom: hudMinimal || wideHud ? bottomOffset + 10 : bottomOffset + 56,
        opacity: hudMinimal ? 0.45 : 1
      }]}>
            <View style={[styles.joyHitBox, wideHud && styles.joyWide]} hitSlop={10} {...joyTouchHandlers}>
              <GlassSurface tintColor={hudGlassTint} style={[styles.joyCircle, wideHud && styles.joyWide, joyActive && {
            borderColor: colors.accent,
            borderWidth: 1.5
          }]}>
                {!wideHud && <View pointerEvents="none" style={styles.joyInnerRing} />}
                <Ionicons name="chevron-up" size={11} color="rgba(255,255,255,0.55)" style={[styles.joyArrow, styles.joyArrowUp]} />
                <Ionicons name="chevron-down" size={11} color="rgba(255,255,255,0.55)" style={[styles.joyArrow, styles.joyArrowDown]} />
                <Ionicons name="chevron-back" size={11} color="rgba(255,255,255,0.55)" style={[styles.joyArrow, styles.joyArrowLeft]} />
                <Ionicons name="chevron-forward" size={11} color="rgba(255,255,255,0.55)" style={[styles.joyArrow, styles.joyArrowRight]} />
                <View pointerEvents="none" style={[styles.joyKnob, joyActive && {
              backgroundColor: colors.accent,
              transform: [{
                translateX: joyKnob.x
              }, {
                translateY: joyKnob.y
              }, {
                scale: 1.08
              }]
            }, !joyActive && {
              transform: [{
                translateX: joyKnob.x
              }, {
                translateY: joyKnob.y
              }]
            }]} />
              </GlassSurface>
            </View>
          </View>

          {!controlsHidden && <View style={[styles.elevRailWrap, wideHud && {
        right: sideRight
      }, {
        bottom: hudMinimal || wideHud ? bottomOffset + 10 : bottomOffset + 56,
        opacity: hudMinimal ? 0.45 : 1
      }]}>
            {elevDragging && <GlassSurface tintColor={hudGlassTint} style={styles.elevBadge}>
                <Text style={[styles.elevBadgeText, {
              color: colors.ink
            }]}>
                  {elevHeight.toFixed(1)}m
                </Text>
              </GlassSurface>}
            <View style={[styles.elevHitBox, {
            height: elevTrackLen + 32
          }]} hitSlop={8} {...elevTouchHandlers}>
              <GlassSurface tintColor={hudGlassTint} style={[styles.elevRailGlass, {
              height: elevTrackLen + 32
            }]}>
                <View pointerEvents="none" style={[styles.elevTrack, {
                height: elevTrackLen
              }]}>
                  <View pointerEvents="none" style={[styles.elevTrackFill, {
                height: `${Math.round(elevNorm * 100)}%`,
                backgroundColor: colors.accent
              }]} />
                  <View pointerEvents="none" style={[styles.elevEyeTick, {
                top: elevEyeTickTop
              }]} />
                  <View pointerEvents="none" style={[styles.elevThumb, {
                top: elevThumbTop - 9,
                borderColor: colors.accent
              }]} />
                </View>
              </GlassSurface>
            </View>
          </View>}
        </>}

      {/* Bottom row, above the tabs: Before/after (upright phone only) and a one-line hint */}
      {!controlsHidden && !hudMinimal && <View pointerEvents="box-none" style={[styles.bottomOverlay, {
      bottom: bottomOffset
    }, wideHud && {
      // (on its side: just under the top row, so the strip and the piece's bar keep the bottom)
      bottom: 'auto',
      top: topOffset + 46,
      justifyContent: 'center',
      left: 160,
      right: 160
    }]}>
          {!wideHud && <GlassSurface interactive tintColor={hudGlassTint} style={styles.actionGroupPill}>
            <Pressable hitSlop={4} onPress={onToggleBefore} accessibilityLabel={before ? 'Show the design' : 'Show the room before'} style={[styles.actionSegBtn, before && {
          backgroundColor: colors.ink
        }]}>
              <Ionicons name="eye-outline" size={15} color={before ? colors.background : colors.ink} />
              <Text style={[styles.beforeText, {
            color: before ? colors.background : colors.ink
          }]} numberOfLines={1}>
                {before ? 'Original' : hasAnyScan ? 'Before/after' : 'Before & after'}
              </Text>
            </Pressable>
            {hasAnyScan && <Pressable hitSlop={4} onPress={() => setScanOverride({
          key: scanUriKey,
          value: !showScanMesh
        })} accessibilityLabel={showScanMesh ? 'Show the plain model' : 'Show the 3D scan'} style={[styles.actionSegBtn, showScanMesh && {
          backgroundColor: colors.accent
        }]}>
                <Ionicons name="cube-outline" size={15} color={showScanMesh ? colors.onAccent : colors.ink} />
                <Text style={[styles.beforeText, {
            color: showScanMesh ? colors.onAccent : colors.ink
          }]} numberOfLines={1}>
                  3D Scan
                </Text>
              </Pressable>}
          </GlassSurface>}
          {hintRead !== hintText && <GlassSurface tintColor={hudGlassTint} style={styles.hintPill}>
            <Text style={[styles.hintText, {
          color: colors.muted
        }]} numberOfLines={1}>
              {hintText}
            </Text>
          </GlassSurface>}
        </View>}

      {/* The ⋯ menu: the less used view tools, each with its name */}
      {menuOpen && !controlsHidden && <>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setMenuOpen(false)} accessibilityLabel="Close the menu" />
          <GlassSurface interactive tintColor={hudGlassTint} style={[styles.menu, {
        top: topOffset + (wideHud ? 44 : 50),
        right: sideRight
      }, wideHud && styles.menuWide]}>
            {[...(wideHud ? [[before ? 'Show the design' : 'Room as it was', 'eye-outline', onToggleBefore, true], [showScanMesh ? 'Plain model' : '3D scan', 'cube-outline', () => setScanOverride({
            key: scanUriKey,
            value: !showScanMesh
          }), hasAnyScan]] : []), ...(menuItems || []).map(item => [...item, true]), ['Reset view', 'refresh', resetCamera, true], ['Zoom in', 'add', () => adjustZoom(1), mode !== 'first'], ['Zoom out', 'remove', () => adjustZoom(-1), mode !== 'first'], ['Put pieces back', 'arrow-undo', onResetPieces, Boolean(onResetPieces) && !before], ['Hide controls', 'eye-off-outline', () => setHudMinimal(true), true], [crispOff ? 'Crisp furniture on' : 'Crisp furniture off', 'sparkles-outline', () => {
            setCrispOff(!crispOff);
            void storageSet(CRISP_OFF_KEY, crispOff ? '0' : '1');
          }, hasCrisp && mode === 'first'], [debugOn ? 'Hide speed readout' : 'Speed readout', 'speedometer-outline', () => {
            setDebugOn(v => !v);
            setDebugStats(null);
          }, __DEV__]].filter(item => item[3]).map(([label, icon, run]) => <Pressable key={label} onPress={() => {
            setMenuOpen(false);
            run();
          }} accessibilityLabel={label} style={[styles.menuItem, wideHud && styles.menuItemWide]}>
                <Ionicons name={icon} size={17} color={colors.ink} />
                <Text style={[styles.menuText, {
              color: colors.ink
            }]}>{label}</Text>
              </Pressable>)}
          </GlassSurface>
        </>}
    </View>;
}

const styles = StyleSheet.create({
  container: {
    borderBottomWidth: 1,
    position: 'relative',
    overflow: 'hidden'
  },
  containerFullScreen: {
    flex: 1,
    borderBottomWidth: 0
  },
  canvasWrap: {
    flex: 1
  },
  glView: {
    flex: 1
  },
  fallbackBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20
  },
  fallbackText: {
    fontSize: 13,
    textAlign: 'center'
  },
  topOverlay: {
    position: 'absolute',
    top: 10,
    left: 12,
    right: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    // (a narrow phone: the round buttons go to a second line instead of off the screen)
    flexWrap: 'wrap',
    gap: 8
  },
  modePill: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: Radii.pill,
    gap: 2
  },
  modeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    height: 36,
    borderRadius: Radii.pill
  },
  modeBtnCompact: {
    paddingHorizontal: 8
  },
  modeBtnText: {
    fontSize: 13,
    fontWeight: '600'
  },
  modeBtnIcon: {
    width: 38,
    height: 34,
    paddingHorizontal: 0,
    justifyContent: 'center'
  },
  roundWide: {
    width: 40,
    height: 40,
    borderRadius: 20,
    paddingHorizontal: 0,
    justifyContent: 'center'
  },
  joyWide: {
    width: 104,
    height: 104,
    borderRadius: 52
  },
  menuWide: {
    width: 400,
    flexDirection: 'row',
    flexWrap: 'wrap'
  },
  menuItemWide: {
    width: '50%'
  },
  topLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 1
  },
  topRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginLeft: 'auto'
  },
  moveChip: {
    height: 42,
    borderRadius: 21
  },
  moveChipBtn: {
    height: 42,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6
  },
  roundBtn: {
    width: 42,
    height: 42,
    borderRadius: 21
  },
  roundBtnInner: {
    width: 42,
    height: 42,
    alignItems: 'center',
    justifyContent: 'center'
  },
  menu: {
    position: 'absolute',
    right: 12,
    minWidth: 196,
    borderRadius: 16,
    paddingVertical: 4,
    zIndex: 30
  },
  menuItem: {
    height: 44,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12
  },
  menuText: {
    fontSize: 15,
    fontWeight: '500'
  },
  scanLoadBox: {
    position: 'absolute',
    alignSelf: 'center',
    top: '46%',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: 'rgba(0,0,0,0.55)'
  },
  debugBox: {
    position: 'absolute',
    left: 12,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: 'rgba(0,0,0,0.55)'
  },
  debugText: {
    color: '#ffffff',
    fontSize: 11,
    fontVariant: ['tabular-nums']
  },
  topIconBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center'
  },
  joyWrap: {
    position: 'absolute',
    left: 16,
    bottom: 54,
    alignItems: 'center'
  },
  joyHitBox: {
    width: 120,
    height: 120,
    borderRadius: 60
  },
  joyCircle: {
    width: 120,
    height: 120,
    borderRadius: 60,
    opacity: 0.88,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative'
  },
  joyInnerRing: {
    position: 'absolute',
    width: 72,
    height: 72,
    borderRadius: 36,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.18)'
  },
  joyArrow: {
    position: 'absolute'
  },
  joyArrowUp: {
    top: 6
  },
  joyArrowDown: {
    bottom: 6
  },
  joyArrowLeft: {
    left: 6
  },
  joyArrowRight: {
    right: 6
  },
  joyKnob: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(255, 255, 255, 0.94)',
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 4,
    shadowOffset: {
      width: 0,
      height: 2
    }
  },
  elevRailWrap: {
    position: 'absolute',
    right: 14,
    bottom: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  elevBadge: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: Radii.pill
  },
  elevBadgeText: {
    fontSize: 11,
    fontWeight: '700'
  },
  elevHitBox: {
    width: 44,
    height: 148
  },
  elevRailGlass: {
    width: 44,
    height: 148,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center'
  },
  elevTrack: {
    width: 4,
    height: 116,
    borderRadius: 2,
    backgroundColor: 'rgba(255, 255, 255, 0.22)',
    position: 'relative',
    justifyContent: 'flex-end'
  },
  elevTrackFill: {
    width: 4,
    borderRadius: 2
  },
  elevEyeTick: {
    position: 'absolute',
    left: -4,
    width: 12,
    height: 1.5,
    backgroundColor: 'rgba(255, 255, 255, 0.5)'
  },
  elevThumb: {
    position: 'absolute',
    left: -7,
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: '#ffffff',
    borderWidth: 2
  },
  bottomOverlay: {
    position: 'absolute',
    bottom: 10,
    left: 14,
    right: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8
  },
  actionGroupPill: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 3,
    borderRadius: Radii.pill,
    gap: 3
  },
  actionSegBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    height: 36,
    borderRadius: Radii.pill
  },
  beforeText: {
    fontSize: 11.5,
    fontWeight: '600'
  },
  hintPill: {
    flexShrink: 1,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: Radii.pill
  },
  hintText: {
    fontSize: 11
  }
});
