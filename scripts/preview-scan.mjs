#!/usr/bin/env node
import { watchFile } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';

// The customer app, whose own code and files the viewer uses (run from the repo's top folder)
const APP_DIR = path.resolve(process.cwd(), 'apps', 'ecommerce');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.bin': 'application/octet-stream'
};

async function findScanDir(requestedId) {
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
  if (!dirs.length) {
    throw new Error('No scans found under .scan-debug/. Run `node scripts/pull-scan.mjs` first.');
  }
  return dirs[0];
}

function renderPage(scanId, rooms = [], room = null, hasSplats = false) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${room ? room.label : `ScanSpace Local Debug Viewer — ${scanId}`}</title>
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; height: 100%; overflow: hidden; background: #16181d; color: #f3f4f6; font-family: system-ui, -apple-system, sans-serif; }
    #canvas { width: 100%; height: 100%; display: block; }
    .hud { position: fixed; top: 14px; left: 14px; right: 14px; display: flex; align-items: center; justify-content: space-between; pointer-events: none; gap: 10px; z-index: 20; }
    .pill { pointer-events: auto; display: flex; align-items: center; gap: 6px; padding: 6px 10px; border-radius: 999px; background: rgba(24, 26, 32, 0.85); border: 1px solid rgba(255,255,255,0.12); backdrop-filter: blur(12px); transition: opacity 0.18s ease; }
    button { background: transparent; color: #e5e7eb; border: none; padding: 6px 11px; border-radius: 999px; cursor: pointer; font-weight: 600; font-size: 13px; }
    button.active { background: #e8772e; color: #fff; }
    button:hover:not(.active) { background: rgba(255,255,255,0.08); }
    #info { font-size: 12px; color: #cbd5e1; padding: 0 8px; }
    .walk-controls { position: fixed; inset: 0; pointer-events: none; display: none; z-index: 15; }
    body.mode-first .walk-controls { display: block; }
    .joy-wrap { position: fixed; left: 22px; bottom: 26px; width: 96px; height: 96px; pointer-events: auto; touch-action: none; user-select: none; transition: opacity 0.18s ease; }
    .joy-circle { width: 96px; height: 96px; border-radius: 48px; background: rgba(24, 26, 32, 0.72); border: 1.5px solid rgba(255,255,255,0.16); backdrop-filter: blur(12px); position: relative; display: flex; align-items: center; justify-content: center; }
    .joy-circle.active { border-color: #e8772e; }
    .joy-inner-ring { position: absolute; width: 56px; height: 56px; border-radius: 28px; border: 1px solid rgba(255,255,255,0.18); pointer-events: none; }
    .joy-arrow { position: absolute; font-size: 10px; line-height: 1; color: rgba(255,255,255,0.55); pointer-events: none; font-weight: 700; }
    .joy-arrow.up { top: 6px; }
    .joy-arrow.down { bottom: 6px; }
    .joy-arrow.left { left: 7px; }
    .joy-arrow.right { right: 7px; }
    .joy-knob { width: 32px; height: 32px; border-radius: 16px; background: rgba(255,255,255,0.94); box-shadow: 0 2px 6px rgba(0,0,0,0.35); pointer-events: none; }
    .joy-circle.active .joy-knob { background: #e8772e; }
    .elev-wrap { position: fixed; right: 20px; bottom: 28px; display: flex; align-items: center; gap: 10px; pointer-events: none; transition: opacity 0.18s ease; }
    .elev-badge { padding: 4px 9px; border-radius: 999px; background: rgba(24, 26, 32, 0.85); border: 1px solid rgba(255,255,255,0.14); font-size: 11px; font-weight: 700; color: #f8fafc; opacity: 0; transition: opacity 0.12s ease; }
    .elev-badge.visible { opacity: 1; }
    .elev-rail { width: 38px; height: 148px; border-radius: 19px; background: rgba(24, 26, 32, 0.72); border: 1px solid rgba(255,255,255,0.14); backdrop-filter: blur(12px); display: flex; align-items: center; justify-content: center; pointer-events: auto; touch-action: none; cursor: ns-resize; user-select: none; }
    .elev-track { width: 4px; height: 116px; border-radius: 2px; background: rgba(255,255,255,0.22); position: relative; pointer-events: none; }
    .elev-fill { position: absolute; left: 0; bottom: 0; width: 4px; border-radius: 2px; background: #e8772e; pointer-events: none; }
    .elev-tick { position: absolute; left: -4px; width: 12px; height: 1.5px; background: rgba(255,255,255,0.55); pointer-events: none; }
    .elev-thumb { position: absolute; left: -7px; width: 18px; height: 18px; border-radius: 9px; background: #fff; border: 2px solid #e8772e; pointer-events: none; }
    /* Walls and floor: a strip under the room, as in the app */
    .paint { position: fixed; left: 50%; bottom: 18px; transform: translateX(-50%); z-index: 19; display: none; flex-direction: column; gap: 8px; width: max-content; max-width: calc(100vw - 28px); padding: 10px 12px; border-radius: 22px; background: rgba(24, 26, 32, 0.9); border: 1px solid rgba(255,255,255,0.12); backdrop-filter: blur(12px); }
    body.painting .paint { display: flex; }
    body.painting .room-title, body.hud-minimal .paint { display: none; }
    body.mode-first .paint { max-width: calc(100vw - 290px); }
    .paint-row { display: flex; align-items: center; gap: 6px; }
    .paint-targets { display: flex; padding: 3px; border-radius: 999px; background: rgba(255,255,255,0.08); }
    .paint-note { flex: 1; font-size: 13px; color: #cbd5e1; padding: 0 8px; }
    .paint-list { display: flex; flex-wrap: wrap; }
    .paint-list button { width: 60px; padding: 4px 0 5px; border-radius: 12px; font-size: 11px; font-weight: 500; color: #cbd5e1; }
    .paint-list i { display: block; width: 34px; height: 34px; margin: 0 auto 5px; border-radius: 50%; border: 1px solid rgba(255,255,255,0.25); outline: 2.5px solid transparent; outline-offset: 2px; }
    .paint-list i.wood { border-radius: 9px; background-image: repeating-linear-gradient(0deg, transparent 0 7px, rgba(0,0,0,0.28) 7px 8px); }
    .paint-list i.tile { border-radius: 9px; background-image: linear-gradient(rgba(0,0,0,0.3), rgba(0,0,0,0.3)), linear-gradient(rgba(0,0,0,0.3), rgba(0,0,0,0.3)); background-size: 1px 100%, 100% 1px; background-position: center; background-repeat: no-repeat; }
    .paint-list i.was { border-style: dashed; border-color: #94a3b8; }
    .paint-list button.active { background: transparent; color: #fff; }
    .paint-list button.active i { outline-color: #e8772e; }
    body.hud-minimal .mode-pill,
    body.hud-minimal .hud-extra { display: none; }
    body.hud-minimal .joy-wrap,
    body.hud-minimal .elev-wrap { opacity: 0.45; }
  </style>
  <script type="importmap">
    {
      "imports": {
        "three": "/three/build/three.module.js",
        "three/addons/": "/three/examples/jsm/"
      }
    }
  </script>
</head>
<body>
  ${room ? `<div class="room-title" style="position:fixed;bottom:22px;left:50%;transform:translateX(-50%);white-space:nowrap;z-index:20;font:700 28px/1 system-ui,sans-serif;color:#fff;text-shadow:0 2px 8px #000;pointer-events:none">${room.label}<span id="solid-tag" style="font:600 14px system-ui,sans-serif;margin-left:10px"></span></div>` : ''}
  <div class="hud">
    ${rooms.length ? `<div class="pill">${rooms.map(r => `<button data-room="${r.key}"${r.key === room?.key ? ' class="active"' : ''}>${r.label}</button>`).join('')}</div>` : ''}
    <div class="pill mode-pill">
      <button id="btn-orbit" class="active">Dollhouse</button>
      <button id="btn-top">Top down</button>
      <button id="btn-first">Walk</button>
    </div>
    <div class="pill hud-extra">
      <button id="btn-paint" title="New wall colours and floors. Or click a wall in the room">Walls &amp; floor</button>
    </div>
    <div class="pill">
      <button id="btn-wire" class="hud-extra">Wireframe</button>
      <button id="btn-backing" class="active hud-extra">Backing</button>
      <button id="btn-clamp" class="active hud-extra">Clamp</button>
      <button id="btn-reset" class="hud-extra">Reset</button>
      <button id="btn-reload" class="hud-extra">Reload Mesh</button>
      <button id="btn-pieces" class="hud-extra" title="Cut the furniture out as pieces: drag one on the floor, R turns the picked one">Pieces</button>
      <button id="btn-hud" title="Clean HUD (H)">HUD</button>
      <span id="info" class="hud-extra">Loading ${room ? room.label : scanId}...</span>
    </div>
    <div class="pill hud-extra" id="storage-pill" style="display:none">
      <button id="btn-putaway" title="Put the picked piece away in storage (P)">Put away</button>
      <span id="storage-list"></span>
    </div>
  </div>
  <div class="paint" id="paint">
    <div class="paint-row">
      <div class="paint-targets">
        <button data-target="wall">One wall</button>
        <button data-target="walls">All walls</button>
        <button data-target="floor">Floor</button>
      </div>
      <span class="paint-note" id="paint-note"></span>
      <button id="btn-turn" title="Lay the floor another way">Turn floor</button>
      <button id="btn-was" title="See the room as it was scanned, without losing your choices">Before</button>
      <button id="btn-paint-close" title="Close">Close</button>
    </div>
    <div class="paint-list" id="paint-list"></div>
  </div>
  <div class="walk-controls" id="walk-controls">
    <div class="joy-wrap" id="joy-wrap">
      <div class="joy-circle" id="joy-circle">
        <div class="joy-inner-ring"></div>
        <span class="joy-arrow up">&#9650;</span>
        <span class="joy-arrow down">&#9660;</span>
        <span class="joy-arrow left">&#9664;</span>
        <span class="joy-arrow right">&#9654;</span>
        <div class="joy-knob" id="joy-knob"></div>
      </div>
    </div>
    <div class="elev-wrap" id="elev-wrap">
      <div class="elev-badge" id="elev-badge">1.5m</div>
      <div class="elev-rail" id="elev-rail" title="Drag to adjust height, double-click to reset">
        <div class="elev-track" id="elev-track">
          <div class="elev-fill" id="elev-fill"></div>
          <div class="elev-tick" id="elev-tick"></div>
          <div class="elev-thumb" id="elev-thumb"></div>
        </div>
      </div>
    </div>
  </div>
  <div id="canvas"></div>

  <script type="module">
    import * as THREE from 'three';
    import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
    import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
    import { segmentScanObjects, wallFacingSides, isMovedFromScan, carryJoined, joinedPieces, carried, slicesOf, trimScanShards, strayBits, looseScraps, wallBulges, wallScraps, floorScraps, scanWalls, offWallSpikes, offFloorScraps, patchInRoom, patchRimToWalls, trimCeilingFringe, scanEdgeFade, keepBackToWall, contactShadowPixels, CONTACT_SHADOW_MARGIN } from '/core/scanObjects.js';
    import { bitsLeftLying, findScanFloor, ghostsWithoutThings, grownOutline, LYING_PIECE_M, PIECE_LOW_M, scanFloorTop, trianglesOf } from '/core/scanFloor.js';
    import { buildFloorCut, buildFloorLightMap, buildFloorShade, buildRoomMirror, createScanFloorMaterial, cutOldFloor, floorLay, keepFloorLikePieceFloor, pieceFloorOdds, roomOnly, scanExposure, STAND_TALL, withoutFloorBase, withoutOldFloor } from '/core/scanFloorMaterial.js';

    import { ALL_WALLS, createWallPaintUniforms, createWallSheet, glowPlaces, PAINT_WALLS, roomForGlow, setWallPaint, wallGlowSteps, WALL_BIT_GLSL, WALL_PAINT_GLSL, wallPaintSteps } from '/core/scanWallPaint.js';
    import { isCabinetWall, wallAt, wallFrames } from '/core/wallPaint.js';
    import { floorFinishes, paintColors } from '/core/finishCatalog.js';
    import { createSheetUniforms, setFlatSheets, SHEET_GLSL, sheetUnder } from '/core/flatSheets.js';
    import { segmentDistance } from '/core/domain.js';
    import { createFlatSheets, readOnSheets, SURFACE_FRAGMENT_SHADER, SURFACE_VERTEX_SHADER } from '/core/flatSheetMesh.js';
    import { parseGlb } from '/core/glbLite.js';
    import { fillOnTop, thingsOnTop } from '/core/pieceLayout.js';
    import { createSplatFrame, createSplatLayer, createSplatViews, dropWallBits, packSplats, photosPerPiece, readPackedSplats, readSplats, splatOwners, splatsHold, splatsUnseen } from '/core/scanSplats.js';

    const SCAN_VERTEX_SHADER = \`
      precision highp float;
      attribute float aPaintMask;
      attribute float aWallIndex;
      attribute float aWallLuma;
      attribute vec3 aVertGain;
      attribute float aFade;
      varying float vFade;
      varying vec2 vUv;
      varying vec3 vAt;
      varying vec3 vNormal_;
      varying vec3 vVertGain;
      varying float vSheet;
      \${SHEET_GLSL}
      void main() {
        vUv = uv;
        vAt = position;
        vNormal_ = normal;
        // (its part of the clean flat ceiling or a wall is not drawn: see components/flatSheets.js)
        vSheet = onSheet(position, normal.y);
        vVertGain = aVertGain;
        vFade = aFade;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    \`;

    const SCAN_FRAGMENT_SHADER = \`
      precision highp float;
      uniform sampler2D uMap;
      uniform float uMaxY;
      varying vec2 vUv;
      varying vec3 vAt;
      varying vec3 vNormal_;
      varying vec3 vVertGain;
      varying float vFade;
      varying float vSheet;
      uniform float uFeather;
      uniform float uShowPaint;
      \${WALL_PAINT_GLSL}
      void main() {
        if (vSheet > 0.0) discard;
        // Where the scan stops, it thins out into the filled surface behind it instead of a hard torn edge
        if (vAt.y > uMaxY || (uMaxY < 500.0 && vAt.y > uMaxY - 0.55 && vNormal_.y < -0.50)) discard;
        vec3 lit = texture2D(uMap, vUv).rgb * vVertGain;
        vec3 over = max(vec3(0.0), lit - 0.85);
        vec3 knee = 0.85 + 0.15 * (over / (0.15 + over));
        vec3 tex = clamp(mix(lit, knee, step(vec3(0.85), lit)), 0.0, 1.0);
        if (uShowPaint > 0.5) tex = paintWall(tex, vAt, vNormal_, cameraPosition, -1.0);
        // Where the scan stops, it fades into the filled surface behind it instead of a hard torn edge
        gl_FragColor = vec4(tex, uFeather > 0.5 ? smoothstep(0.0, 1.0, vFade) : 1.0);
      }
    \`;

    // New paint, by the app's own code (components/scanWallPaint.js): every painted surface shares these settings
    const palette = new THREE.DataTexture(new Uint8Array(PAINT_WALLS * 2 * 4), PAINT_WALLS, 2, THREE.RGBAFormat);
    const wallPaint = createWallPaintUniforms(palette), flatSheets = createSheetUniforms();
    const showsPaint = { value: 0 };   // (off while there is nothing to draw: no cost)
    const patchTop = { value: 999 };
    // The cloud's patches: a patch knows its wall, and is painted by the same map as the scan round it
    function patchMaterial(tex) {
      return new THREE.ShaderMaterial({
        uniforms: { ...wallPaint, ...flatSheets, uMap: { value: tex }, uShowPaint: showsPaint, uMaxY: patchTop },
        vertexShader: SURFACE_VERTEX_SHADER,
        fragmentShader: SURFACE_FRAGMENT_SHADER,
        side: THREE.FrontSide
      });
    }

    function makeColorCubeTexture() {
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 256;
      const ctx = canvas.getContext('2d');
      for (let b4 = 0; b4 < 16; b4++) {
        for (let g4 = 0; g4 < 16; g4++) {
          for (let r4 = 0; r4 < 16; r4++) {
            const tileX = (b4 & 3) * 16 + r4;
            const tileY = (b4 >> 2) * 16 + g4;
            ctx.fillStyle = \`rgb(\${r4 * 17}, \${g4 * 17}, \${b4 * 17})\`;
            ctx.fillRect(tileX * 4, tileY * 4, 4, 4);
          }
        }
      }
      const tex = new THREE.CanvasTexture(canvas);
      tex.flipY = false;
      tex.generateMipmaps = false;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      return tex;
    }

    function parseSCM1(bytes, manifest) {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (view.getUint32(0, true) !== 0x53434d31) throw new Error('Invalid SCM1 magic');
      const version = view.getUint32(4, true);
      if (version !== 1 && version !== 2) throw new Error('Unsupported SCM1 version: ' + version);
      const totalVerts = view.getUint32(8, true);
      const totalIndices = view.getUint32(12, true);
      const strideBytes = version === 2 ? 44 : 32;
      const vertBaseByte = 16;
      const idxBaseByte = 16 + totalVerts * strideBytes;
      const chunks = [];
      let sx = 0, sy = 0, sz = 0, cnt = 0;

      for (const kf of manifest.keyframes || []) {
        const vOff = Number(kf.vertexOffset) || 0;
        const vCount = Number(kf.vertexCount) || 0;
        const iOff = Number(kf.indexOffset) || 0;
        const iCount = Number(kf.indexCount) || 0;
        if (vCount < 3 || iCount < 3) continue;
        const g = Array.isArray(kf.colorGain) && kf.colorGain.length === 3 ? kf.colorGain : [1, 1, 1];
        const positions = new Float32Array(vCount * 3);
        const uvs = new Float32Array(vCount * 2);
        const paintMasks = new Float32Array(vCount);
        const wallIndices = new Float32Array(vCount);
        const wallLumas = new Float32Array(vCount);
        const vertGains = new Float32Array(vCount * 3);
        const indices = new Uint16Array(iCount);
        for (let v = 0; v < vCount; v++) {
          const fByte = vertBaseByte + (vOff + v) * strideBytes;
          const px = view.getFloat32(fByte, true);
          const py = view.getFloat32(fByte + 4, true);
          const pz = view.getFloat32(fByte + 8, true);
          positions[v * 3] = px;
          positions[v * 3 + 1] = py;
          positions[v * 3 + 2] = pz;
          uvs[v * 2] = view.getFloat32(fByte + 12, true);
          uvs[v * 2 + 1] = view.getFloat32(fByte + 16, true);
          paintMasks[v] = view.getFloat32(fByte + 20, true);
          wallIndices[v] = view.getFloat32(fByte + 24, true);
          wallLumas[v] = view.getFloat32(fByte + 28, true);
          if (version === 2) {
            vertGains[v * 3] = view.getFloat32(fByte + 32, true);
            vertGains[v * 3 + 1] = view.getFloat32(fByte + 36, true);
            vertGains[v * 3 + 2] = view.getFloat32(fByte + 40, true);
          } else {
            vertGains[v * 3] = g[0];
            vertGains[v * 3 + 1] = g[1];
            vertGains[v * 3 + 2] = g[2];
          }
          if (Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz)) {
            sx += px; sy += py; sz += pz; cnt += 1;
          }
        }
        for (let k = 0; k < iCount; k++) {
          indices[k] = view.getUint16(idxBaseByte + (iOff + k) * 2, true);
        }
        chunks.push({ ...kf, positions, uvs, paintMasks, wallIndices, wallLumas, vertGains, indices });
      }
      return {
        version,
        chunks,
        totalVerts,
        totalIndices,
        centroid: cnt > 0 ? { x: sx / cnt, y: sy / cnt, z: sz / cnt } : { x: 2, y: 1.2, z: 2 }
      };
    }

    const container = document.getElementById('canvas');
    // (a room with splats smooths its edges itself, without the splats: see createSplatFrame)
    const WITH_SPLATS = ${hasSplats} && new URLSearchParams(location.search).get('splats') !== '0';
    const renderer = new THREE.WebGLRenderer({ antialias: !WITH_SPLATS, powerPreference: 'high-performance' });
    window.scanRenderer = renderer;
    renderer.setPixelRatio(Math.min(1.5, window.devicePixelRatio));
    renderer.setSize(window.innerWidth, window.innerHeight);
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    // ?bg=ff00ff: a loud background, so gaps in the room show up in checks
    scene.background = new THREE.Color('#' + (new URLSearchParams(location.search).get('bg') || '16181d').replace(/[^0-9a-f]/gi, '').slice(0, 6));
    window.scanScene = scene;
    scene.add(new THREE.AmbientLight(0xffffff, 0.92));
    scene.add(new THREE.HemisphereLight(0xf6f3ee, 0xb99d7a, 0.35));
    const camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.05, 80);
    window.scanCamera = camera;
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;

    let meshGroup = new THREE.Group();
    scene.add(meshGroup);
    scene.add(createWallSheet(wallPaint, { uShowPaint: showsPaint, uMaxY: patchTop }));
    let backingGroup = new THREE.Group();
    let backingCeilMesh = null;
    let backingWallMeshes = [];
    scene.add(backingGroup);
    let materials = [];
    let centroid = { x: 2, y: 1.2, z: 2 };
    let ceilingHeight = 2.6;
    let mode = 'orbit';
    const patchClip = new THREE.Plane(new THREE.Vector3(0, -1, 0), 999);
    renderer.localClippingEnabled = true;
    let wireframe = false;
    let showBacking = true;
    let noBacking = false;  // hole patches loaded: the plain backing is gone, not just hidden
    let backFloorMesh = null;  // the plain backing's floor (hidden under a new floor)
    let clampWalk = true;
    let hudMinimal = false;
    let walkPoly = [];
    const keys = new Set();

    const fpState = {
      targetX: 2,
      targetY: 1.48,
      targetZ: 2,
      targetYaw: 0,
      targetPitch: -0.06,
      x: 2,
      y: 1.48,
      z: 2,
      yaw: 0,
      pitch: -0.06,
      joyX: 0,
      joyY: 0,
      lastMs: performance.now()
    };

    function insidePoly2D(px, pz, poly) {
      let inside = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const ax = poly[i].x, az = poly[i].z;
        const bx = poly[j].x, bz = poly[j].z;
        if ((az > pz) !== (bz > pz) && px < ((bx - ax) * (pz - az)) / ((bz - az) || 1e-6) + ax) {
          inside = !inside;
        }
      }
      return inside;
    }

    function segmentDist2D(px, pz, a, b) {
      const dx = b.x - a.x, dz = b.z - a.z;
      const lenSq = dx * dx + dz * dz;
      if (lenSq < 1e-6) return Math.hypot(px - a.x, pz - a.z);
      const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (pz - a.z) * dz) / lenSq));
      return Math.hypot(px - (a.x + t * dx), pz - (a.z + t * dz));
    }

    function isPointWalkableInPoly(px, pz, poly, radius = 0.28) {
      if (!Array.isArray(poly) || poly.length < 3) return true;
      if (!insidePoly2D(px, pz, poly)) return false;
      for (let i = 0; i < poly.length; i++) {
        if (segmentDist2D(px, pz, poly[i], poly[(i + 1) % poly.length]) < radius) return false;
      }
      return true;
    }

    function clampWalkStep(curX, curZ, nextX, nextZ, poly, radius = 0.28) {
      if (!clampWalk || !Array.isArray(poly) || poly.length < 3) return { x: nextX, z: nextZ };
      if (isPointWalkableInPoly(nextX, nextZ, poly, radius)) return { x: nextX, z: nextZ };
      const dx = nextX - curX, dz = nextZ - curZ;
      let bestIdx = -1, bestD = Infinity;
      for (let i = 0; i < poly.length; i++) {
        const d = segmentDist2D(curX, curZ, poly[i], poly[(i + 1) % poly.length]);
        if (d < bestD) { bestD = d; bestIdx = i; }
      }
      if (bestIdx >= 0) {
        const a = poly[bestIdx], b = poly[(bestIdx + 1) % poly.length];
        const ex = b.x - a.x, ez = b.z - a.z, len = Math.hypot(ex, ez);
        if (len > 1e-4) {
          const tx = ex / len, tz = ez / len;
          const slide = dx * tx + dz * tz;
          const sx = curX + tx * slide, sz = curZ + tz * slide;
          if (isPointWalkableInPoly(sx, sz, poly, radius)) return { x: sx, z: sz };
        }
      }
      if (isPointWalkableInPoly(nextX, curZ, poly, radius)) return { x: nextX, z: curZ };
      if (isPointWalkableInPoly(curX, nextZ, poly, radius)) return { x: curX, z: nextZ };
      return { x: curX, z: curZ };
    }

    function findSafeInteriorPoint(poly, fallback) {
      if (!Array.isArray(poly) || poly.length < 3) return fallback;
      const c = {
        x: poly.reduce((s, p) => s + p.x, 0) / poly.length,
        z: poly.reduce((s, p) => s + p.z, 0) / poly.length
      };
      if (isPointWalkableInPoly(c.x, c.z, poly, 0.30)) return c;
      const xs = poly.map(p => p.x), zs = poly.map(p => p.z);
      const minX = Math.min(...xs), maxX = Math.max(...xs);
      const minZ = Math.min(...zs), maxZ = Math.max(...zs);
      const step = Math.max(0.18, Math.max(maxX - minX, maxZ - minZ) / 48);
      let best = fallback, bestDist = Infinity;
      for (let x = minX + 0.15; x < maxX; x += step) {
        for (let z = minZ + 0.15; z < maxZ; z += step) {
          const d = Math.hypot(x - c.x, z - c.z);
          if (d < bestDist && isPointWalkableInPoly(x, z, poly, 0.30)) {
            best = { x, z };
            bestDist = d;
          }
        }
      }
      return best;
    }

    function computeDefaultFpYaw(start, poly) {
      if (!Array.isArray(poly) || poly.length < 3) return 0.4;
      let bestYaw = 0.4, bestDist = -1;
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i], next = poly[(i + 1) % poly.length];
        for (const c of [p, { x: (p.x + next.x) * 0.5, z: (p.z + next.z) * 0.5 }]) {
          const dx = c.x - start.x, dz = c.z - start.z, d = Math.hypot(dx, dz);
          if (d > bestDist) { bestDist = d; bestYaw = Math.atan2(-dx, -dz); }
        }
      }
      return bestYaw;
    }

    function signedArea2D(poly) {
      let sum = 0;
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length];
        sum += a.x * b.z - b.x * a.z;
      }
      return sum * 0.5;
    }

    function fitBackingPolygonToMesh(poly, chunks, roomCeilH) {
      const n = poly.length;
      if (n < 3 || !Array.isArray(chunks) || !chunks.length) return poly;
      const origArea = signedArea2D(poly);
      if (Math.abs(origArea) < 0.25) return poly;
      const polySign = origArea >= 0 ? 1 : -1;
      const edgeDirs = [];
      const edgeNorms = [];
      const insets = new Array(n).fill(0);

      for (let i = 0; i < n; i++) {
        const a = poly[i], b = poly[(i + 1) % n];
        const dx = b.x - a.x, dz = b.z - a.z;
        const len = Math.hypot(dx, dz);
        if (len < 0.20) {
          edgeDirs.push({ x: 1, z: 0 });
          edgeNorms.push({ x: 0, z: 1 });
          continue;
        }
        const tx = dx / len, tz = dz / len;
        const inX = polySign >= 0 ? -tz : tz;
        const inZ = polySign >= 0 ? tx : -tx;
        edgeDirs.push({ x: tx, z: tz });
        edgeNorms.push({ x: inX, z: inZ });

        const dists = [];
        for (const ch of chunks) {
          const pos = ch.positions;
          for (let k = 0; k < pos.length; k += 6) {
            const py = pos[k + 1];
            if (py < 0.65 || py > roomCeilH - 0.45) continue;
            const px = pos[k], pz = pos[k + 2];
            const proj = (px - a.x) * tx + (pz - a.z) * tz;
            if (proj < 0.20 || proj > len - 0.20) continue;
            const sd = (px - a.x) * inX + (pz - a.z) * inZ;
            if (sd > -0.25 && sd < 1.10) dists.push(sd);
          }
        }
        if (dists.length >= 40) {
          dists.sort((u, v) => u - v);
          const p05 = dists[Math.floor(0.05 * (dists.length - 1))];
          if (p05 > 0.18) insets[i] = Math.min(p05 - 0.06, 0.85);
          else if (p05 < 0.06) insets[i] = Math.max(p05 - 0.06, -0.3);
        }
      }

      if (insets.every(v => v === 0)) return poly;
      const out = [];
      for (let i = 0; i < n; i++) {
        const iPrev = (i - 1 + n) % n;
        const p1 = {
          x: poly[iPrev].x + edgeNorms[iPrev].x * insets[iPrev],
          z: poly[iPrev].z + edgeNorms[iPrev].z * insets[iPrev]
        };
        const p2 = {
          x: poly[i].x + edgeNorms[i].x * insets[i],
          z: poly[i].z + edgeNorms[i].z * insets[i]
        };
        const d1 = edgeDirs[iPrev], d2 = edgeDirs[i];
        const det = -d1.x * d2.z + d1.z * d2.x;
        if (Math.abs(det) > 0.15) {
          const rhsX = p2.x - p1.x, rhsZ = p2.z - p1.z;
          const t = (-rhsX * d2.z + rhsZ * d2.x) / det;
          const ix = p1.x + d1.x * t, iz = p1.z + d1.z * t;
          if (Math.hypot(ix - poly[i].x, iz - poly[i].z) <= 1.25) {
            out.push({ x: ix, z: iz });
            continue;
          }
        }
        out.push({
          x: poly[i].x + 0.5 * (edgeNorms[iPrev].x * insets[iPrev] + edgeNorms[i].x * insets[i]),
          z: poly[i].z + 0.5 * (edgeNorms[iPrev].z * insets[iPrev] + edgeNorms[i].z * insets[i])
        });
      }
      const newArea = signedArea2D(out);
      if (newArea * polySign <= 0.25 * Math.abs(origArea)) return poly;
      return out;
    }

    function buildBackingWallGeometry(a, b, roomCeilH, polySign, chunks) {
      const dx = b.x - a.x, dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      const tx = dx / len, tz = dz / len;
      const inX = polySign >= 0 ? -tz : tz;
      const inZ = polySign >= 0 ? tx : -tx;
      const cellS = 0.25;
      const cols = Math.max(1, Math.ceil(len / cellS));
      const rows = Math.max(1, Math.ceil(roomCeilH / cellS));
      const wideCnt = new Int32Array(cols * rows);
      const behindCnt = new Int32Array(cols * rows);
      let totalWide = 0;

      if (Array.isArray(chunks)) {
        for (const ch of chunks) {
          const pos = ch.positions;
          for (let k = 0; k < pos.length; k += 6) {
            const py = pos[k + 1];
            if (py < 0 || py > roomCeilH) continue;
            const px = pos[k], pz = pos[k + 2];
            const proj = (px - a.x) * tx + (pz - a.z) * tz;
            if (proj < 0 || proj > len) continue;
            const sd = (px - a.x) * inX + (pz - a.z) * inZ;
            const c = Math.min(cols - 1, Math.floor(proj / cellS));
            const r = Math.min(rows - 1, Math.floor(py / cellS));
            const ci = r * cols + c;
            if (sd >= -0.24 && sd <= 0.85) { wideCnt[ci]++; totalWide++; }
            else if (sd < -0.24 && sd > -4.0) behindCnt[ci]++;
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

      const isPhantomWall = (totalWide / Math.max(0.5, len)) < 220;
      const colEmptyCut = new Uint8Array(cols);
      let cRun = 0;
      while (cRun < cols) {
        if (colBandWide[cRun] < 2) {
          let cEnd = cRun;
          while (cEnd < cols && colBandWide[cEnd] < 2) cEnd++;
          if (cEnd - cRun >= 3) {
            let adjBeh = false;
            for (let k = Math.max(0, cRun - 2); k <= Math.min(cols - 1, cEnd + 1); k++) {
              if (colTopBehindRow[k] >= 0) { adjBeh = true; break; }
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

      const posArr = [];
      const idxArr = [];
      const flip = polySign < 0;
      const nz = flip ? -1 : 1;
      for (let r = 0; r < rows; r++) {
        const y0 = r * cellS;
        const y1 = Math.min(roomCeilH, (r + 1) * cellS);
        if (y1 - y0 < 1e-4) continue;
        for (let c = 0; c < cols; c++) {
          let isOpening = false;
          if (Array.isArray(chunks) && chunks.length) {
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
          const u0 = c * cellS;
          const u1 = Math.min(len, (c + 1) * cellS);
          if (u1 - u0 < 1e-4) continue;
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

    function hexToRgb01(hex) {
      if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) return null;
      return [
        parseInt(hex.slice(1, 3), 16) / 255,
        parseInt(hex.slice(3, 5), 16) / 255,
        parseInt(hex.slice(5, 7), 16) / 255
      ];
    }

    function rgb01ToHex(r, g, b) {
      return '#' + [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0')).join('');
    }

    function resolveWarmBackingColors(wallBaseColors) {
      const bright = [];
      for (const hex of Array.isArray(wallBaseColors) ? wallBaseColors : []) {
        const rgb = hexToRgb01(hex);
        if (!rgb) continue;
        const lum = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
        if (lum >= 0.48) bright.push({ rgb, lum });
      }
      bright.sort((a, b) => a.lum - b.lum);
      const medianRgb = bright.length
        ? bright[Math.floor(bright.length / 2)].rgb
        : [0.847, 0.824, 0.780]; // #d8d2c7
      return (hex) => {
        const rgb = hexToRgb01(hex);
        if (!rgb) return rgb01ToHex(medianRgb[0], medianRgb[1], medianRgb[2]);
        let [r, g, b] = rgb;
        let lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        if (lum < 0.55) {
          r = r * 0.30 + medianRgb[0] * 0.70;
          g = g * 0.30 + medianRgb[1] * 0.70;
          b = b * 0.30 + medianRgb[2] * 0.70;
          lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        }
        if (lum < 0.55) {
          const lift = (0.55 - lum) / Math.max(0.05, 1.0 - lum);
          r = r + (0.92 - r) * lift;
          g = g + (0.90 - g) * lift;
          b = b + (0.86 - b) * lift;
        }
        return rgb01ToHex(r, g, b);
      };
    }

    let subtleFloorBackingTex = null;
    function getSubtleFloorBackingTexture() {
      if (subtleFloorBackingTex) return subtleFloorBackingTex;
      const size = 256;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#cfc3b1';
      ctx.fillRect(0, 0, size, size);
      let seed = 1337;
      const rand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
      };
      for (let i = 0; i < 420; i++) {
        const x = rand() * size;
        const y = rand() * size;
        const rad = 10 + rand() * 34;
        const light = rand() > 0.5;
        ctx.fillStyle = light ? 'rgba(255, 250, 240, 0.045)' : 'rgba(120, 102, 82, 0.045)';
        ctx.beginPath();
        ctx.arc(x, y, rad, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.strokeStyle = 'rgba(135, 120, 102, 0.14)';
      ctx.lineWidth = 2;
      ctx.strokeRect(1, 1, size - 2, size - 2);
      ctx.beginPath();
      ctx.moveTo(size * 0.5, 0);
      ctx.lineTo(size * 0.5, size);
      ctx.moveTo(0, size * 0.5);
      ctx.lineTo(size, size * 0.5);
      ctx.stroke();
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(1 / 1.5, 1 / 1.5);
      subtleFloorBackingTex = tex;
      return tex;
    }

    function rebuildBackingShell(header, wallBaseColors, roomCeilH, chunks) {
      scene.remove(backingGroup);
      backingGroup = new THREE.Group();
      backingCeilMesh = null;
      backingWallMeshes = [];
      const polyRaw = header?.polygon;
      if (!Array.isArray(polyRaw) || polyRaw.length < 3) {
        walkPoly = [];
        scene.add(backingGroup);
        return;
      }
      const minX = Number(header.minX) || 0;
      const minZ = Number(header.minZ) || 0;
      const rawPoly = polyRaw.map(p => ({ x: Number(p[0]) - minX, z: Number(p[1]) - minZ }));
      const poly = fitBackingPolygonToMesh(rawPoly, chunks, roomCeilH);
      walkPoly = poly;
      const shape = new THREE.Shape();
      poly.forEach((pt, idx) => {
        if (idx === 0) shape.moveTo(pt.x, -pt.z);
        else shape.lineTo(pt.x, -pt.z);
      });
      shape.closePath();

      const floorGeo = new THREE.ShapeGeometry(shape);
      const backFloorMat = new THREE.MeshStandardMaterial({
        color: '#ffffff',
        map: getSubtleFloorBackingTexture(),
        roughness: 0.96,
        metalness: 0,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const backFloor = new THREE.Mesh(floorGeo, backFloorMat);
      backFloor.rotation.x = -Math.PI / 2;
      backFloor.position.y = 0.0;
      backFloor.renderOrder = -10;
      backFloor.visible = !floorState.choice;
      backFloorMesh = backFloor;
      backingGroup.add(backFloor);

      const pickWarmWallHex = resolveWarmBackingColors(wallBaseColors);
      const polySign = signedArea2D(poly) >= 0 ? 1 : -1;
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length];
        const dx = b.x - a.x, dz = b.z - a.z;
        const len = Math.hypot(dx, dz);
        if (len < 0.08) continue;
        const candHex = Array.isArray(wallBaseColors) ? wallBaseColors[i] : null;
        const wallHex = pickWarmWallHex(candHex);
        const wallMat = new THREE.MeshStandardMaterial({
          color: wallHex,
          roughness: 0.96,
          metalness: 0,
          side: THREE.FrontSide,
          depthWrite: false
        });
        const wallMesh = new THREE.Mesh(buildBackingWallGeometry(a, b, roomCeilH, polySign, chunks), wallMat);
        wallMesh.position.set(a.x, 0, a.z);
        wallMesh.rotation.y = -Math.atan2(dz, dx);
        wallMesh.renderOrder = -10;
        backingWallMeshes.push(wallMesh);
        backingGroup.add(wallMesh);
      }

      const backCeilMat = new THREE.MeshStandardMaterial({
        color: '#e6e1d8',
        roughness: 0.96,
        metalness: 0,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      backingCeilMesh = new THREE.Mesh(floorGeo.clone(), backCeilMat);
      backingCeilMesh.rotation.x = -Math.PI / 2;
      backingCeilMesh.position.y = roomCeilH;
      backingCeilMesh.renderOrder = -10;
      backingCeilMesh.visible = mode === 'first';
      backingGroup.add(backingCeilMesh);

      backingGroup.visible = showBacking;
      if (!noBacking) scene.add(backingGroup);
      addFilledSurfaces(backingGroup, roomCeilH);
    }

    // Filled surfaces (holefill/planes.json beside the scan, from the hole-filling test): each wall, the floor and the
    // ceiling as one photo with its holes filled, in place of the plain backing colours. ?filled=0 turns them off.
    async function addFilledSurfaces(group, roomCeilH) {
      if (new URLSearchParams(location.search).get('filled') !== '1') return;  // hole fill paused: ?filled=1 shows it
      let planes;
      try {
        const r = await fetch('/scan/holefill/planes.json');
        if (!r.ok) return;
        planes = await r.json();
      } catch { return; }
      const loader = new THREE.TextureLoader();
      const mat = name => {
        const tex = loader.load('/scan/holefill/' + name + '_final.jpg');
        tex.colorSpace = THREE.SRGBColorSpace;
        return new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, depthWrite: false });
      };
      for (const m of backingWallMeshes) m.visible = false;
      for (const p of planes) {
        if (p.name.startsWith('wall')) {
          const [ax, az] = p.a, [bx, bz] = p.b;
          const len = Math.hypot(bx - ax, bz - az), dx = (bx - ax) / len, dz = (bz - az) / len;
          const geo = new THREE.BufferGeometry();
          // Just behind where the scanned wall really is, so the scan stays in front
          const back = p.offset - 0.03;
          const nx = -dz * p.inward, nz = dx * p.inward;
          const ox = nx * back, oz = nz * back;
          geo.setAttribute('position', new THREE.Float32BufferAttribute([
            ax + ox, 0, az + oz, bx + ox, 0, bz + oz, bx + ox, roomCeilH, bz + oz, ax + ox, roomCeilH, az + oz], 3));
          geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, roomCeilH / p.h, 0, roomCeilH / p.h], 2));
          geo.setIndex([0, 1, 2, 0, 2, 3]);
          const mesh = new THREE.Mesh(geo, mat(p.name));
          mesh.renderOrder = -10;
          group.add(mesh);
        } else {
          const [mnx, mnz] = p.min, [mxx, mxz] = p.max;
          const y = p.name === 'floor' ? 0.0 : roomCeilH;
          const geo = new THREE.BufferGeometry();
          // The room's outline, as a fan (it is convex enough), mapped onto the photo of the whole outline's box
          const pts = p.polygon;
          geo.setAttribute('position', new THREE.Float32BufferAttribute(pts.flatMap(([x, z]) => [x, y, z]), 3));
          geo.setAttribute('uv', new THREE.Float32BufferAttribute(pts.flatMap(([x, z]) => [(x - mnx) / (mxx - mnx), (mxz - z) / (mxz - mnz)]), 2));
          const idx = [];
          for (let i = 1; i < pts.length - 1; i++) idx.push(0, i, i + 1);
          geo.setIndex(idx);
          const mesh = new THREE.Mesh(geo, mat(p.name));
          mesh.renderOrder = -10;
          if (p.name === 'ceiling') { mesh.visible = mode === 'first'; backingCeilMesh && (backingCeilMesh.visible = false); }
          else for (const c of group.children) if (c.geometry?.type === 'ShapeGeometry' && c !== backingCeilMesh) c.visible = false;
          group.add(mesh);
        }
      }
    }

    function eyeRange() {
      const minH = 0.65;
      const maxH = Math.max(1.35, ceilingHeight - 0.30);
      return { minH, maxH, defH: Math.min(1.48, maxH) };
    }

    function syncElevUI() {
      const { minH, maxH, defH } = eyeRange();
      const span = Math.max(0.1, maxH - minH);
      const norm = Math.max(0, Math.min(1, (fpState.targetY - minH) / span));
      const defNorm = Math.max(0, Math.min(1, (defH - minH) / span));
      document.getElementById('elev-fill').style.height = (norm * 100).toFixed(1) + '%';
      document.getElementById('elev-thumb').style.top = ((1 - norm) * 116 - 9).toFixed(1) + 'px';
      document.getElementById('elev-tick').style.top = ((1 - defNorm) * 116).toFixed(1) + 'px';
      document.getElementById('elev-badge').textContent = fpState.targetY.toFixed(1) + 'm';
    }

    function applyModeCamera() {
      document.body.classList.toggle('mode-first', mode === 'first');
      const maxY = mode === 'first' ? 999.0 : Math.max(1.5, ceilingHeight - 0.18);
      // the fill patches are cut at the same height as the scan, and the ceiling's fill shows only inside (as in the app)
      patchClip.constant = patchTop.value = maxY;
      try { updateHolePatches(); } catch { /* patches not loaded yet */ }
      for (const m of materials) {
        m.uniforms.uMaxY.value = maxY;
        m.side = mode === 'first' ? THREE.DoubleSide : THREE.FrontSide;
      }
      if (backingCeilMesh) {
        backingCeilMesh.visible = mode === 'first';
      }
      const wallCutH = mode === 'first' ? ceilingHeight : Math.max(1.5, ceilingHeight - 0.18);
      const wallScaleY = wallCutH / Math.max(0.1, ceilingHeight);
      for (const wMesh of backingWallMeshes) {
        wMesh.scale.y = wallScaleY;
        wMesh.position.y = 0;
      }
      if (mode === 'orbit') {
        controls.enabled = true;
        camera.fov = 58;
        camera.updateProjectionMatrix();
        camera.rotation.order = 'XYZ';
        controls.target.set(centroid.x, centroid.y * 0.7, centroid.z);
        camera.position.set(centroid.x + 3.6, 4.2, centroid.z + 3.6);
        controls.update();
      } else if (mode === 'top') {
        controls.enabled = true;
        camera.fov = 58;
        camera.updateProjectionMatrix();
        camera.rotation.order = 'XYZ';
        controls.target.set(centroid.x, centroid.y * 0.7, centroid.z);
        camera.position.set(centroid.x, 7.2, centroid.z + 0.01);
        controls.update();
      } else {
        controls.enabled = false;
        const { defH } = eyeRange();
        const safeStart = findSafeInteriorPoint(walkPoly, { x: centroid.x, z: centroid.z });
        let aimYaw = computeDefaultFpYaw(safeStart, walkPoly);
        const dx = centroid.x - safeStart.x, dz = centroid.z - safeStart.z;
        if (Math.hypot(dx, dz) > 0.25 && walkPoly.length < 3) aimYaw = Math.atan2(-dx, -dz);
        fpState.targetX = safeStart.x;
        fpState.targetZ = safeStart.z;
        fpState.targetY = defH;
        fpState.targetYaw = aimYaw;
        fpState.targetPitch = -0.06;
        fpState.x = safeStart.x;
        fpState.z = safeStart.z;
        fpState.y = defH;
        fpState.yaw = aimYaw;
        fpState.pitch = -0.06;
        camera.fov = 66;
        camera.updateProjectionMatrix();
        camera.position.set(fpState.x, fpState.y, fpState.z);
        camera.rotation.order = 'YXZ';
        camera.rotation.set(fpState.pitch, fpState.yaw, 0);
        syncElevUI();
      }
    }

    function scanMaterial(tex, feather) {
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          ...wallPaint,
          ...flatSheets,
          uMap: { value: tex },
          uShowPaint: showsPaint,
          uMaxY: { value: mode === 'first' ? 999.0 : Math.max(1.5, ceilingHeight - 0.18) },
          uFeather: { value: feather ? 1.0 : 0.0 }
        },
        vertexShader: SCAN_VERTEX_SHADER,
        fragmentShader: SCAN_FRAGMENT_SHADER,
        wireframe,
        transparent: !!feather,
        side: mode === 'first' ? THREE.DoubleSide : THREE.FrontSide
      });
      materials.push(mat);
      return mat;
    }

    // The room in a few draws: every photo (scan, hole patches, solid models) is cut to the bits its triangles use, the
    // bits are packed into a few big pictures, and all triangles on one picture are drawn at once. A room was some 1,300
    // draws and 1.4 GB of pictures. ?fast=0 draws it the old way, photo by photo.
    const PACK_PAD = 4;        // pixels kept round each bit, for the smoothing and the two smaller copies
    const PACK_MAX_SIDE = 1024;
    // sizes kept of each big picture: one, as sharp as the photos (?copies=3 keeps two smaller ones too: a little softer)
    const SCAN_COPIES = Number(new URLSearchParams(location.search).get('copies') || 1);
    function jpegSize(b) {
      for (let at = 2; at + 9 < b.length;) {
        if (b[at] !== 0xff) return null;
        const k = b[at + 1];
        if (k >= 0xc0 && k <= 0xcf && k !== 0xc4 && k !== 0xc8 && k !== 0xcc) return [(b[at + 7] << 8) | b[at + 8], (b[at + 5] << 8) | b[at + 6]];
        at += 2 + ((b[at + 2] << 8) | b[at + 3]);
      }
      return null;
    }
    // items: { width, height, open(): Promise<ImageBitmap>, uvs, tris (vertex numbers) } -> each gets packedUv and page (per vertex)
    async function packPhotos(items, colorSpace, copies) {   // copies: how many sizes to keep of each picture
      const side = Math.min(4096, renderer.capabilities.maxTextureSize);
      const rects = [];
      for (const it of items) {
        const n = it.uvs.length / 2, up = new Int32Array(n).map((_, i) => i);
        const root = v => { while (up[v] !== v) v = up[v] = up[up[v]]; return v; };
        for (let i = 0; i < it.tris.length; i += 3) { const a = root(it.tris[i]); up[root(it.tris[i + 1])] = a; up[root(it.tris[i + 2])] = a; }
        it.packedUv = new Float32Array(it.uvs.length);
        it.page = new Uint8Array(n);
        it.rects = new Map();
        it.rectOf = new Array(n);
        for (const v of new Set(it.tris)) {
          const k = root(v), x = Math.min(1, Math.max(0, it.uvs[v * 2])) * it.width, y = Math.min(1, Math.max(0, it.uvs[v * 2 + 1])) * it.height;
          let q = it.rects.get(k);
          if (!q) { it.rects.set(k, q = { x0: x, y0: y, x1: x, y1: y }); rects.push(q); }
          q.x0 = Math.min(q.x0, x); q.x1 = Math.max(q.x1, x); q.y0 = Math.min(q.y0, y); q.y1 = Math.max(q.y1, y);
          it.rectOf[v] = q;
        }
      }
      const up4 = x => Math.ceil(x / 4) * 4;
      for (const q of rects) {
        q.x0 = Math.floor(q.x0) - PACK_PAD; q.y0 = Math.floor(q.y0) - PACK_PAD;
        q.sw = Math.ceil(q.x1) + PACK_PAD - q.x0; q.sh = Math.ceil(q.y1) + PACK_PAD - q.y0;
        const s = Math.min(1, PACK_MAX_SIDE / Math.max(q.sw, q.sh));
        q.w = s < 1 ? Math.round(q.sw * s) : q.sw; q.h = s < 1 ? Math.round(q.sh * s) : q.sh;
      }
      rects.sort((a, b) => b.h - a.h);
      const heights = [0];
      let x = 0, y = 0, row = 0;
      for (const q of rects) {
        if (x + q.w > side) { x = 0; y += row; row = 0; }
        if (y + q.h > side) { heights.push(0); x = 0; y = 0; row = 0; }
        q.page = heights.length - 1; q.dx = x; q.dy = y;
        x += up4(q.w); row = Math.max(row, up4(q.h));
        heights[q.page] = Math.max(heights[q.page], y + row);
      }
      const canvases = heights.map(h => { const c = new OffscreenCanvas(side, Math.min(side, Math.max(4, h))); c.ctx = c.getContext('2d', { willReadFrequently: true, alpha: false }); return c; });
      for (const it of items) {
        for (let v = 0; v < it.rectOf.length; v++) {
          const q = it.rectOf[v];
          if (!q) continue;
          const px = Math.min(1, Math.max(0, it.uvs[v * 2])) * it.width, py = Math.min(1, Math.max(0, it.uvs[v * 2 + 1])) * it.height;
          it.page[v] = q.page;
          it.packedUv[v * 2] = (q.dx + (px - q.x0) * q.w / q.sw) / side;
          it.packedUv[v * 2 + 1] = (q.dy + (py - q.y0) * q.h / q.sh) / canvases[q.page].height;
        }
      }
      let next = 0;
      await Promise.all(Array.from({ length: 4 }, async () => {
        while (next < items.length) {
          const it = items[next++];
          if (!it.rects.size) continue;
          const bmp = await it.open();
          if (!bmp) continue;
          for (const q of it.rects.values()) {
            const c = canvases[q.page].ctx;
            // at the photo's own edge there is nothing beyond: its border colours are spread outward first
            const ix = Math.max(0, q.x0), iy = Math.max(0, q.y0), iw = Math.min(it.width, q.x0 + q.sw) - ix, ih = Math.min(it.height, q.y0 + q.sh) - iy;
            if (iw < q.sw || ih < q.sh) c.drawImage(bmp, ix, iy, iw, ih, q.dx, q.dy, q.w, q.h);
            c.drawImage(bmp, ix, iy, iw, ih, q.dx + (ix - q.x0) * q.w / q.sw, q.dy + (iy - q.y0) * q.h / q.sh, iw * q.w / q.sw, ih * q.h / q.sh);
          }
          bmp.close?.();
        }
      }));
      for (const it of items) { it.rects = null; it.rectOf = null; }
      return canvases.map(c0 => {
        const levels = [c0];
        for (let k = 1; k < copies; k++) {
          const a = levels[k - 1], c = new OffscreenCanvas(a.width / 2, a.height / 2);
          c.getContext('2d', { willReadFrequently: true, alpha: false }).drawImage(a, 0, 0, c.width, c.height);
          levels.push(c);
        }
        const tex = new THREE.Texture(c0);
        if (copies > 1) tex.mipmaps = levels;
        tex.colorSpace = colorSpace;
        tex.flipY = false;
        tex.generateMipmaps = false;
        tex.minFilter = copies > 1 ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.needsUpdate = true;
        renderer.initTexture(tex);
        tex.userData.mb = levels.reduce((s, c) => s + c.width * c.height * 4, 0) / 1048576;
        for (const c of levels) { c.width = 1; c.height = 1; }   // on the GPU now
        return tex;
      });
    }

    // The scan's own triangles: one shared set of corners, one index list per big picture
    let roomGroup = null;
    const packed = { parts: new Map(), pages: null, base: null, vertPage: null, has: null, busy: false };
    // ?bulge=0: the wall as scanned behind furniture (swelling into it), for comparing
    const BULGE_FIX = new URLSearchParams(location.search).get('bulge') !== '0';
    function drawnParts(item) {   // the scanned triangles drawn with a piece
      if (!hasModel(item)) return piecesState.found.triangles.get(item.scanSourceId) || [];
      const extra = piecesState.found.extra?.get(item.scanSourceId) || [];
      if (!BULGE_FIX) return extra;
      // without the spikes of wall lying on its top against the wall
      piecesState.walls ||= scanWalls(piecesState.chunks, piecesState.polygon);
      const kept = offWallSpikes(piecesState.chunks, extra, piecesState.walls);
      return isMovedFromScan(item) || floorState.choice ? offFloorScraps(piecesState.chunks, kept) : kept;
    }
    // Under a new floor, a piece leaves out the scanned floor it was cut with (the floor bent up into its foot)
    // (and a moved piece leaves it behind)
    function cutsFloor(item) { return (!!floorState.choice || isMovedFromScan(item)) && item.dimensions.height >= PIECE_LOW_M && piecesState.chunks.length > 0; }
    function pieceParts(item, parts) {
      if (!cutsFloor(item)) return parts;
      const bits = floorFound().pieceFloor;
      return parts.map(p => ({ chunk: p.chunk, triangles: [...p.triangles].filter(t => !bits[p.chunk]?.[t]) }));
    }
    function pageIndex(lists) {   // [[chunk, its vertex numbers]] -> one index list per page
      const out = packed.pages.map(() => []);
      for (const [ci, I] of lists) {
        const b = packed.base[ci], P = packed.vertPage[ci];
        for (let i = 0; i < I.length; i += 3) out[P[I[i]]].push(b + I[i], b + I[i + 1], b + I[i + 2]);
      }
      return out;
    }
    async function packScan() {
      packed.busy = true;
      const chunks = piecesState.chunks, items = [];
      // All of the scan, not just what is drawn now: a new floor asks what the floor it hides and the pieces shown as
      // solid models look like in the photos
      const used = chunks.map((c, ci) => meshGroup.children[ci].userData.holeFill ? [] : c.indices);
      await Promise.all(chunks.map(async (c, ci) => {
        if (!used[ci].length) return;
        const r = await fetch('/scan/' + c.textureFile);
        if (!r.ok) return;
        const blob = await r.blob(), size = jpegSize(new Uint8Array(await blob.arrayBuffer()));
        if (size) items[ci] = { width: size[0], height: size[1], uvs: c.uvs, tris: used[ci], open: () => createImageBitmap(blob, { colorSpaceConversion: 'none' }).catch(() => null) };
      }));
      const texs = await packPhotos(items.filter(Boolean), THREE.NoColorSpace, SCAN_COPIES);
      const total = chunks.reduce((s, c) => s + c.positions.length / 3, 0);
      const A = { position: [3], uv: [2], normal: [3], aVertGain: [3] };
      for (const k in A) A[k].push(new Float32Array(total * A[k][0]));
      packed.base = []; packed.vertPage = []; packed.has = [];
      let at = 0;
      chunks.forEach((c, ci) => {
        const g = meshGroup.children[ci].geometry;
        packed.base.push(at);
        packed.vertPage.push(items[ci]?.page || new Uint8Array(c.positions.length / 3));
        const has = new Uint8Array(c.positions.length / 3);
        if (items[ci]) for (const v of used[ci]) has[v] = 1;
        packed.has.push(has);
        A.position[1].set(c.positions, at * 3);
        A.uv[1].set(items[ci]?.packedUv || c.uvs, at * 2);
        A.normal[1].set(g.attributes.normal.array, at * 3);
        A.aVertGain[1].set(c.vertGains, at * 3);
        at += c.positions.length / 3;
      });
      const attrs = Object.entries(A).map(([k, [n, a]]) => [k, new THREE.BufferAttribute(a, n)]);
      for (const p of packed.pages || []) { roomGroup.remove(p.mesh); p.tex.dispose(); materials = materials.filter(m => m !== p.mesh.material); }
      packed.pages = texs.map(tex => {
        const geo = new THREE.BufferGeometry();
        for (const [k, a] of attrs) geo.setAttribute(k, a);
        const mesh = new THREE.Mesh(geo, scanMaterial(tex, false));
        roomGroup.add(mesh);
        return { tex, mesh };
      });
      packed.busy = false;
      packed.parts.clear();
      refreshPacked();
    }
    function refreshPacked() {
      if (!packed.pages || packed.busy) return;
      const lists = [];
      let missing = false;
      const check = (ci, I) => { const h = packed.has[ci]; for (let i = 0; i < I.length; i++) if (!h[I[i]]) { missing = true; return; } };
      meshGroup.children.forEach((m, ci) => { if (!m.userData.holeFill) { lists.push([ci, m.geometry.index.array]); check(ci, m.geometry.index.array); } });
      cutRoom();
      if (missing) { packScan().then(() => { if (piecesState.group) rebuildPieceGroup(); }); return; }   // (furniture shown as scanned again)
      pageIndex(lists).forEach((l, n) => { const g = packed.pages[n].mesh.geometry; g.setIndex(new THREE.BufferAttribute(Uint32Array.from(l), 1)); g.computeBoundingSphere(); });
      dirty(500);
    }
    // .glb scenes -> for each, one mesh per group name and big picture
    // (paint: the room's patches, drawn by patchMaterial; the pictures then keep the photos' own values)
    async function packModels(scenes, paint) {
      const items = [], plain = scenes.map(() => []);
      scenes.forEach(({ scene: s, groupOf, side }, si) => {
        s.updateMatrixWorld(true);
        s.traverse(m => {
          if (!m.isMesh) return;
          const g = m.geometry.clone().applyMatrix4(m.matrixWorld), map = m.material.map;
          if (!map || !g.attributes.uv) { plain[si].push(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: !!g.attributes.color, side }))); return; }
          let top = m; while (top.parent && top.parent !== s) top = top.parent;
          items.push({ si, group: groupOf(top.name || m.name, g), width: map.image.width, height: map.image.height, open: async () => map.image, uvs: g.attributes.uv.array, tris: g.index.array, pos: g.attributes.position.array });
        });
      });
      const texs = await packPhotos(items, paint ? THREE.NoColorSpace : THREE.SRGBColorSpace, SCAN_COPIES);
      const mats = new Map();
      return scenes.map(({ side }, si) => {
        const out = new THREE.Group(), sets = new Map();
        for (const m of plain[si]) { m.userData.packed = true; out.add(m); }
        for (const it of items) if (it.si === si) for (let i = 0; i < it.tris.length; i += 3) {
          const page = it.page[it.tris[i]], key = it.group + '|' + page;
          let q = sets.get(key);
          if (!q) sets.set(key, q = { name: it.group, page, pos: [], uv: [], idx: [], seen: new Map() });
          let seen = q.seen.get(it);
          if (!seen) q.seen.set(it, seen = new Map());
          for (let k = 0; k < 3; k++) {
            const v = it.tris[i + k];
            let n = seen.get(v);
            if (n === undefined) { seen.set(v, n = q.pos.length / 3); q.pos.push(it.pos[v * 3], it.pos[v * 3 + 1], it.pos[v * 3 + 2]); q.uv.push(it.packedUv[v * 2], it.packedUv[v * 2 + 1]); }
            q.idx.push(n);
          }
        }
        for (const q of sets.values()) {
          const g = new THREE.BufferGeometry();
          g.setAttribute('position', new THREE.Float32BufferAttribute(q.pos, 3));
          g.setAttribute('uv', new THREE.Float32BufferAttribute(q.uv, 2));
          g.setIndex(q.idx);
          const mk = q.page + '|' + side;
          if (!mats.has(mk)) mats.set(mk, paint ? patchMaterial(texs[q.page]) : new THREE.MeshBasicMaterial({ map: texs[q.page], side }));
          if (paint) {
            const n = q.pos.length / 3, wall = /__wall(\\d+)$/.exec(q.name);
            g.setAttribute('aSlot', new THREE.BufferAttribute(new Float32Array(n).fill(wall ? Number(wall[1]) : -1), 1));
            g.setAttribute('aRect', new THREE.BufferAttribute(new Float32Array(n * 4).map((_, i) => (i % 4 > 1 ? 1 : 0)), 4));
            g.setAttribute('aOwn', new THREE.BufferAttribute(new Float32Array(n).fill(-1), 1));   // (see layOnSheets)
          }
          const m = new THREE.Mesh(g, mats.get(mk));
          m.name = q.name;
          m.userData.packed = true;
          out.add(m);
        }
        return out;
      });
    }
    async function packRoom() {
      const until = performance.now() + 60000;
      while (!(piecesState.modelsDone && piecesState.holesDone && piecesState.found) && performance.now() < until) await new Promise(res => setTimeout(res, 50));
      const ids = Object.keys(piecesState.rebuilt), raw = piecesState.rawHoles;
      // the wall fill as room-space triangles (only the wall swelling with fill behind it is cut away)
      if (raw) {
        raw.updateMatrixWorld(true);
        piecesState.wallFill = [];
        const v = new THREE.Vector3();
        raw.traverse(m => {
          if (!m.isMesh || !/__wall/.test(m.name + '__' + (m.parent?.name || ''))) return;
          const P = m.geometry.attributes.position, I = m.geometry.index;
          const n = I ? I.count : P.count, out = new Float32Array(n * 3);
          for (let k = 0; k < n; k++) { v.fromBufferAttribute(P, I ? I.getX(k) : k).applyMatrix4(m.matrixWorld); out[k * 3] = v.x; out[k * 3 + 1] = v.y; out[k * 3 + 2] = v.z; }
          piecesState.wallFill.push(out);
        });
      }
      const scenes = ids.map(id => ({ scene: piecesState.rebuilt[id].scene, groupOf: () => 'model', side: THREE.DoubleSide }));
      const done = await packModels(scenes);
      const holes = raw && (await packModels([{ scene: raw, groupOf: (n, g) => { const [kind, a, b] = n.split('__'); return kind === 'hole' ? (a.startsWith('stand') && piecesState.found?.onTop?.some(thing => fillOnTop(thing, g.attributes.position.array)) ? n : 'hole__' + a) : kind + '__' + a + '__' + b; }, side: THREE.FrontSide }], true))[0];
      ids.forEach((id, i) => { piecesState.rebuilt[id].scene = done[i]; });
      await packScan();
      if (raw) showHoles(holes);
      piecesState.rawHoles = null;
      if (piecesState.items.some(isAway)) applyPieces();   // (what lay on a piece that has gone is told by its colour)
      // (what the first drag needs is worked out now, not under the pointer)
      else if (!piecesState.found || !checkFloorColour(floorFound())) rebuildPieceGroup();
      if (piecesState.found && piecesState.polygon?.length > 2) dragOutline();
      if (solidTag && SOLID_IN_PLACE) solidTag.textContent = 'solid furniture';
      window.scanSolidReady = true;
      dirty(1000);
      readWalls();
    }
    let dirtyUntil = 0;
    function dirty(ms) { dirtyUntil = Math.max(dirtyUntil, performance.now() + ms); }

    async function loadScan() {
      const [metaResp, headerResp] = await Promise.all([
        fetch('/scan/room-preview.json?t=' + Date.now()),
        fetch('/scan/header.json?t=' + Date.now())
      ]);
      const preview = await metaResp.json();
      const header = headerResp.ok ? await headerResp.json() : null;
      ceilingHeight = Number(preview.ceiling_height_m || header?.ceilingHeight) || 2.6;
      const manifest = preview.metadata?.scanMesh;
      if (!manifest) {
        document.getElementById('info').textContent = 'No scanMesh manifest in room-preview.json';
        return;
      }

      const binResp = await fetch('/scan/mesh.bin?t=' + Date.now());
      if (!binResp.ok) {
        rebuildBackingShell(header, manifest.wallBaseColors, ceilingHeight, []);
        document.getElementById('info').textContent = \`No mesh.bin (\${preview.keyframe_count} raw keyframes ready)\`;
        return;
      }
      const bytes = new Uint8Array(await binResp.arrayBuffer());
      const parsed = parseSCM1(bytes, manifest);
      // Torn fringe and loose bits off first, as the app does
      if (new URLSearchParams(location.search).get('trim') !== '0') trimScanShards(parsed.chunks);
      centroid = parsed.centroid;
      const filledSurfaces = new URLSearchParams(location.search).get('filled') === '1' && (await fetch('/scan/holefill/planes.json')).ok;
      if (filledSurfaces) trimCeilingFringe(parsed.chunks, ceilingHeight);
      const fades = scanEdgeFade(parsed.chunks);
      piecesState.feather = filledSurfaces;
      rebuildBackingShell(header, manifest.wallBaseColors, ceilingHeight, parsed.chunks);

      if (FAST && roomGroup) { location.reload(); return; }
      scene.remove(meshGroup);
      meshGroup = new THREE.Group();
      roomGroup = new THREE.Group();
      roomGroup.add(meshGroup);
      window.scanMeshGroup = roomGroup;
      window.THREE_ = THREE;
      materials = [];
      const texLoader = new THREE.TextureLoader();
      const holeFillTex = makeColorCubeTexture();

      for (const chunk of parsed.chunks) {
        const file = chunk.textureFile || 'kf_0.jpg';
        let tex;
        if (file === 'hole_fill.jpg') {
          tex = holeFillTex;
        } else if (FAST) {
          tex = null;
        } else {
          tex = texLoader.load('/scan/' + file + '?t=' + Date.now());
          tex.flipY = false;
          tex.generateMipmaps = false;
          tex.minFilter = THREE.LinearFilter;
          tex.magFilter = THREE.LinearFilter;
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(chunk.positions, 3));
        geo.setAttribute('uv', new THREE.BufferAttribute(chunk.uvs, 2));
        geo.setAttribute('aPaintMask', new THREE.BufferAttribute(chunk.paintMasks, 1));
        geo.setAttribute('aWallIndex', new THREE.BufferAttribute(chunk.wallIndices, 1));
        geo.setAttribute('aWallLuma', new THREE.BufferAttribute(chunk.wallLumas, 1));
        geo.setAttribute('aVertGain', new THREE.BufferAttribute(chunk.vertGains, 3));
        geo.setAttribute('aFade', new THREE.BufferAttribute(fades[parsed.chunks.indexOf(chunk)], 1));
        geo.setIndex(new THREE.BufferAttribute(chunk.indices, 1));
        geo.computeVertexNormals();

        const mat = scanMaterial(tex, filledSurfaces);
        const chunkMesh = new THREE.Mesh(geo, mat);
        chunkMesh.userData.allIndices = chunk.indices;
        chunkMesh.userData.holeFill = file === 'hole_fill.jpg';
        if (FAST) chunkMesh.visible = chunkMesh.userData.holeFill;   // drawn by the packed room instead
        meshGroup.add(chunkMesh);
      }
      scene.add(roomGroup);
      if (FAST) packRoom();
      loadHolePatches();
      piecesState.sheets = loadFlatSheets();
      piecesState.chunks = parsed.chunks;
      piecesState.polygon = preview.metadata?.floorPolygon || header?.polygon || [];
      piecesState.found = null;
      applyPieces();
      applyModeCamera();
      document.getElementById('info').textContent =
        \`\${preview.room_name ? preview.room_name + ' · ' : ''}\${parsed.chunks.length} photos · \${Math.round(parsed.totalIndices / 3).toLocaleString()} tris\`;
    }

    // Furniture pieces, cut out with the app's own code (apps/ecommerce/src/features/scanspace/core/scanObjects.js)
    // Furniture standing where it was scanned shows its solid rebuilt model (rebuilt/<id>.glb), not the scanned
    // triangles, which on clutter are shards of many photos. ?solid=0 (or ?rebuilt=0) shows the scanned ones again.
    // Pieces start on, since only they swap the model in; the Pieces button then shows the boxes and allows dragging.
    const viewerParams = new URLSearchParams(location.search);
    const SOLID_IN_PLACE = viewerParams.get('solid') !== '0' && viewerParams.get('rebuilt') !== '0';
    const FAST = viewerParams.get('fast') !== '0' && viewerParams.get('filled') !== '1';
    const solidTag = document.getElementById('solid-tag');
    if (solidTag) solidTag.textContent = SOLID_IN_PLACE ? 'solid furniture' : 'furniture as scanned';
    // A moved piece looks exactly as it did standing in its place: no other model, no made-up back. ?swap=1: as before
    const SWAP_ON_MOVE = viewerParams.get('swap') === '1';
    // Storage: a piece put away is out of the room (its spot filled as when it is moved) until placed again; which
    // pieces are away is kept in this browser per room
    const isAway = it => !!it.stored || isMovedFromScan(it);
    const placedItems = () => piecesState.items.filter(it => !it.stored);
    const STORE_KEY = 'scanStorage:' + (new URLSearchParams(location.search).get('room') || '');
    const piecesState = { edit: !SOLID_IN_PLACE, rebuilt: {}, backs: SWAP_ON_MOVE, on: SOLID_IN_PLACE, chunks: [], polygon: [], found: null, items: [], group: null, picked: null, drag: null };
    // A new floor (the floor buttons), as the app draws it: apps/ecommerce/src/features/scanspace/core/scanFloor.js finds the scanned
    // floor, apps/ecommerce/src/features/scanspace/components/scanFloorMaterial.js draws the new one in the photos' light
    const FLOORS = Object.fromEntries(floorFinishes.map(f => {
      const kind = f.kind.toLowerCase();
      return [f.id, { kind, color: f.color, tileSize: { wood: 0.22, vinyl: 0.2, tile: 0.6 }[kind] }];
    }));
    const floorState = { choice: null, turn: 0, found: null, light: undefined, exposure: 1, mesh: null, maps: {}, shown: 0 };
    const PIECE_COLORS = ['#e6194b', '#3cb44b', '#ffe119', '#4363d8', '#f58231', '#911eb4', '#46f0f0', '#f032e6', '#bcf60c', '#fabebe', '#008080', '#e6beff'];
    function pickTriangles(indices, list) {
      const out = new Uint16Array(list.length * 3);
      list.forEach((t, n) => { out[n * 3] = indices[t * 3]; out[n * 3 + 1] = indices[t * 3 + 1]; out[n * 3 + 2] = indices[t * 3 + 2]; });
      return out;
    }
    // Rebuilt pieces (image-to-3D test): rebuilt/pieces.json beside the scan lists a .glb per piece id
    (async () => {
      // photo outlines (SAM 2 test) hand triangles from one piece to another: rebuilt/assign.json
      const ra = await fetch('/scan/rebuilt/assign.json').catch(() => null);
      if (ra && ra.ok && new URLSearchParams(location.search).get('assign') !== '0') piecesState.assign = await ra.json();
      // pieces cut again on the laptop (chair apart from the desk): rebuilt/regroup.json. ?regroup=0 turns it off
      const rg = await fetch('/scan/rebuilt/regroup.json').catch(() => null);
      if (rg && rg.ok && viewerParams.get('regroup') !== '0') { const j = await rg.json(); piecesState.regroup = j.pieces; piecesState.regroupHide = j.hide || []; piecesState.regroupAll = !!j.replace; }
      // object labels from photo outlines: segmentScanObjects cuts pieces that hold two outlined objects. ?photo=0 turns off
      const rp = await fetch('/scan/rebuilt/photo_labels.json').catch(() => null);
      if (rp && rp.ok && new URLSearchParams(location.search).get('photo') !== '0') piecesState.photoLabels = await rp.json();
      if (piecesState.found && (piecesState.regroup || piecesState.photoLabels)) { piecesState.found = null; holeGhosts = null; applyPieces(); }
      if (new URLSearchParams(location.search).get('rebuilt') === '0') { piecesState.modelsDone = true; return; }  // ?rebuilt=0 shows the pieces as scanned
      const r = await fetch('/scan/rebuilt/pieces.json').catch(() => null);
      const list = r && r.ok ? await r.json() : [];
      if (!list.length) { piecesState.modelsDone = true; return; }
      const loader = new GLTFLoader();
      let left = list.length;
      const loaded = () => {
        left--;
        if (solidTag && SOLID_IN_PLACE) solidTag.textContent = left > 0 ? 'loading solid furniture ' + (list.length - left) + ' of ' + list.length : 'solid furniture';
        if (left <= 0) piecesState.modelsDone = true;
        if (!FAST) window.scanSolidReady = left <= 0;
      };
      if (solidTag && SOLID_IN_PLACE) solidTag.textContent = 'loading solid furniture 0 of ' + list.length;
      for (const e of list) {
        loader.load('/scan/rebuilt/' + e.file, gltf => {
          piecesState.rebuilt[e.id] = { ...e, scene: gltf.scene };
          if (piecesState.group && !FAST) rebuildPieceGroup();
          loaded();
        }, undefined, loaded);
      }
    })();
    function hasModel(item) { return (SOLID_IN_PLACE || (SWAP_ON_MOVE && isMovedFromScan(item))) && !!piecesState.rebuilt[item.scanSourceId]; }
    // The rebuilt model, turned so the side the photo saw faces where the camera stood, sized into the piece's box
    function rebuiltModel(item) {
      const e = piecesState.rebuilt[item.scanSourceId];
      if (!e) return null;
      const o = item.scanOrigin;
      const model = e.scene.clone(true);
      model.traverse(m => {
        if (!m.isMesh || m.userData.packed) return;
        // plain unlit texture, like the scan itself (the export marks it metallic, which renders black without an environment)
        const map = m.material.map;
        if (map) map.colorSpace = THREE.SRGBColorSpace;
        m.material = new THREE.MeshBasicMaterial({ map, vertexColors: !map && !!m.geometry.attributes.color, side: THREE.DoubleSide });
      });
      // Over a new floor, without the model's flat base: it reaches past the piece with the old floor's photo on it
      // (a rug or anything else this low keeps all of itself)
      if (cutsFloor(item)) {
        model.updateMatrixWorld(true);
        const baseY = new THREE.Box3().setFromObject(model).min.y;
        // and without the floor bits round its feet, where the scan's floor rose onto them (the app's cut)
        const found = floorFound(), cut = floorCut();
        const topAt = found && e.frame === 'piece' ? scanFloorTop(piecesState.chunks, found) : null;
        const place = new THREE.Matrix4().compose(new THREE.Vector3(o.x, 0, o.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), o.rotation), new THREE.Vector3(1, 1, 1));
        model.traverse(m => {
          if (!m.isMesh) return;
          const local = baseY - m.matrixWorld.elements[13];
          m.geometry = withoutFloorBase(m.geometry, local, topAt ? { toScan: place.clone().multiply(m.matrixWorld), topAt, ground: found.height, low: item.dimensions.height < STAND_TALL } : null);
          if (cut && e.frame === 'piece') m.material = cutOldFloor(m.material.clone(), cut, place.clone().multiply(m.matrixWorld), floorOdds(item));
        });
      }
      // Simplified pieces (cloud/splat-test/simplify_pieces.py) are already in the piece's own frame at true size:
      // placed as they are, so a piece keeps exactly its size and spot when it is picked up
      if (e.frame === 'piece') {
        const frame = new THREE.Group();
        frame.rotation.y = o.rotation;
        frame.position.set(o.x, 0, o.z);
        frame.add(model);
        return frame;
      }
      // the model's +z is the side the photo saw; in the piece's own frame, snap that to the quarter turn nearest the camera
      const camYaw = Math.atan2(e.camera[0] - o.x, e.camera[2] - o.z) + (e.yawOffset || 0);
      const rel = Math.round((camYaw - o.rotation) / (Math.PI / 2)) * (Math.PI / 2);
      const turn = new THREE.Group();
      turn.rotation.y = rel;
      turn.add(model);
      const holder = new THREE.Group();
      holder.add(turn);
      holder.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(holder);
      const size = box.getSize(new THREE.Vector3());
      const centre = box.getCenter(new THREE.Vector3());
      turn.position.set(-centre.x, -box.min.y, -centre.z);
      const { width, height, depth } = item.dimensions;
      // height is the most reliable measure; the other two may stretch at most 25% away from it
      const sy = height / size.y;
      const clampTo = v => Math.min(sy * 1.25, Math.max(sy * 0.8, v));
      const frame = new THREE.Group();
      frame.rotation.y = o.rotation;
      frame.scale.set(clampTo(width / size.x), sy, clampTo(depth / size.z));
      frame.add(holder);
      frame.position.set(o.x, 0, o.z);
      return frame;
    }
    function buildPiece(item, n) {
      const outer = new THREE.Group();
      outer.position.set(item.position.x, 0, item.position.z);
      outer.rotation.y = item.rotation - item.scanOrigin.rotation;
      outer.userData.item = item;
      outer.userData.moved = isMovedFromScan(item);
      const inner = new THREE.Group();
      inner.position.set(-item.scanOrigin.x, 0, -item.scanOrigin.z);
      outer.add(inner);
      const bySplats = !!splatState.layer && splatState.drawn.has(item.scanSourceId);
      // (a piece drawn by splats keeps its solid shape at hand, for the sides no photo took: see chooseSides)
      const rebuilt = (!bySplats || splatState.views) && hasModel(item) ? rebuiltModel(item) : null;
      const solid = new THREE.Group();
      inner.add(solid);
      outer.userData.solid = solid;
      if (rebuilt) {
        rebuilt.traverse(m => { m.userData.piece = outer; });
        solid.add(rebuilt);
      }
      if (bySplats && !splatState.views) { /* drawn by the splat layer, see placeSplats */ }
      else if (FAST && packed.pages) {
        const key = item.scanSourceId + (rebuilt ? '' : '|scan') + (cutsFloor(item) ? '|floor' : '');
        let parts = packed.parts.get(key);
        if (!parts) {
          parts = [];
          pageIndex(pieceParts(item, drawnParts(item)).map(p => [p.chunk, pickTriangles(piecesState.chunks[p.chunk].indices, [...p.triangles])])).forEach((l, n) => {
            if (!l.length) return;
            const geo = new THREE.BufferGeometry();
            const all = packed.pages[n].mesh.geometry.attributes;
            for (const name of Object.keys(all)) geo.setAttribute(name, all[name]);
            geo.setIndex(new THREE.BufferAttribute(Uint32Array.from(l), 1));
            const mat = packed.pages[n].mesh.material, cut = cutsFloor(item) && floorCut();
            const own = withoutOldFloor(mat, cut || null, cut ? floorOdds(item) : null);
            own.uniforms.uShowPaint = { value: 0 };   // (a shelf's back lies as flat on the wall as the wall)
            parts.push([geo, own]);
            materials.push(own);
          });
          packed.parts.set(key, parts);
        }
        for (const [geo, mat] of parts) { const mesh = new THREE.Mesh(geo, mat); mesh.frustumCulled = false; mesh.userData.piece = outer; solid.add(mesh); }
      } else if (!FAST) for (const part of pieceParts(item, rebuilt ? piecesState.found.extra?.get(item.scanSourceId) || [] : piecesState.found.triangles.get(item.scanSourceId) || [])) {
        const src = meshGroup.children[part.chunk];
        if (!src) continue;
        const geo = new THREE.BufferGeometry();
        for (const name of Object.keys(src.geometry.attributes)) geo.setAttribute(name, src.geometry.attributes[name]);
        geo.setIndex(new THREE.BufferAttribute(pickTriangles(src.userData.allIndices, part.triangles), 1));
        const mesh = new THREE.Mesh(geo, src.material);
        mesh.userData.piece = outer;
        solid.add(mesh);
      }
      const { width, height, depth } = item.dimensions;
      const frame = new THREE.Group();
      frame.rotation.y = item.scanOrigin.rotation;
      const box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(width, height, depth)),
        new THREE.LineBasicMaterial({ color: piecesState.picked === item ? '#ffffff' : PIECE_COLORS[n % PIECE_COLORS.length] }));
      box.position.y = height / 2;
      if (piecesState.edit) frame.add(box);
      // An invisible box, so pressing anywhere inside the outline grabs the piece
      const grab = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), new THREE.MeshBasicMaterial({ visible: false }));
      grab.position.y = height / 2;
      grab.userData.piece = outer;
      frame.add(grab);
      // Moved: a soft shadow on the floor under it (same as the app)
      if (isMovedFromScan(item)) {
        const tex = new THREE.DataTexture(contactShadowPixels(64, width, depth), 64, 64, THREE.RGBAFormat);
        tex.minFilter = tex.magFilter = THREE.LinearFilter;
        tex.needsUpdate = true;
        const shadow = new THREE.Mesh(new THREE.PlaneGeometry(width + 2 * CONTACT_SHADOW_MARGIN, depth + 2 * CONTACT_SHADOW_MARGIN),
          new THREE.MeshBasicMaterial({ color: '#000000', alphaMap: tex, transparent: true, depthWrite: false }));
        shadow.rotation.x = -Math.PI / 2;
        shadow.position.y = 0.006;
        shadow.renderOrder = 2;
        frame.add(shadow);
      }
      // Moved away from its wall: close the unseen side with a thin, flattened copy of the piece (same as the app)
      if (isMovedFromScan(item) && piecesState.backs && !rebuilt) {
        const o = item.scanOrigin, c = Math.cos(o.rotation), sn = Math.sin(o.rotation);
        for (const side of wallFacingSides(item, piecesState.polygon)) {
          const plane = side.sign * ((side.axis === 'x' ? width : depth) / 2 - 0.005);
          const own = piecesState.found.triangles.get(item.scanSourceId) || [];
          const flat = !FAST ? own.map(part => [meshGroup.children[part.chunk], part]) : !packed.pages ? [] : pageIndex(own.map(q => [q.chunk, pickTriangles(piecesState.chunks[q.chunk].indices, [...q.triangles])])).map((l, n) => [packed.pages[n].mesh, l]);
          for (const [src, part] of flat) {
            if (!src || part.length === 0) continue;
            const idx = FAST ? Uint32Array.from(part) : pickTriangles(src.userData.allIndices, part.triangles);
            const sp = src.geometry.attributes.position.array, pos = new Float32Array(sp);
            for (const v of idx) {
              const dx = sp[v * 3] - o.x, dz = sp[v * 3 + 2] - o.z;
              let u = dx * c - dz * sn, w = dx * sn + dz * c;
              if (side.axis === 'x') u = plane + (u - plane) * 0.08; else w = plane + (w - plane) * 0.08;
              pos[v * 3] = o.x + u * c + w * sn;
              pos[v * 3 + 2] = o.z - u * sn + w * c;
            }
            const geo = new THREE.BufferGeometry();
            for (const name of Object.keys(src.geometry.attributes)) geo.setAttribute(name, name === 'position' ? new THREE.BufferAttribute(pos, 3) : src.geometry.attributes[name]);
            geo.setIndex(new THREE.BufferAttribute(idx, 1));
            let mat = src.material;
            if (mat.side !== THREE.DoubleSide) { mat = mat.clone(); mat.side = THREE.DoubleSide; }
            const mesh = new THREE.Mesh(geo, mat);
            mesh.userData.piece = outer;
            inner.add(mesh);
          }
        }
      }
      outer.add(frame);
      return outer;
    }
    // For checks from the browser console: window.scanPieces.items[n].position, then window.scanPieces.rebuild()
    // Hole patches (test): holefill/patches.glb beside the scan, from cloud/holefill/patch_holes.py. Flat patches on
    // the room's own floor, walls and ceiling: "hole__*" always shown, "piece__<id>__*" only once that piece has moved.
    // With them on, the plain backing and the old hole fill are not drawn. ?holes=0 turns them off.
    let holesGroup = null;
    let holeGhosts = {}, holeGhostList = {};
    function loadHolePatches() {
      fetch('/scan/holefill/patches.json?t=' + Date.now()).then(r => r.ok ? r.json() : null).then(j => { holeGhostList = j?.ghosts || {}; holeGhosts = null; }).catch(() => {});
      if (holesGroup) { scene.remove(holesGroup); holesGroup = null; }
      if (new URLSearchParams(location.search).get('holes') === '0') { piecesState.holesDone = true; return; }
      new GLTFLoader().load('/scan/holefill/patches.glb?t=' + Date.now(), gltf => {
        if (FAST) { piecesState.rawHoles = gltf.scene; piecesState.holesDone = true; } else showHoles(gltf.scene);
      }, undefined, () => { piecesState.holesDone = true; });
    }
    // The ceiling and walls as clean flat pictures: holefill/flat.glb, from cloud/holefill/flat_surfaces.py. ?flat=0: without
    let sheetMesh = null, sheetPlanes = null, sheetFlat = null;
    // (each patch learns which flat surface it lies on, once both are here)
    function layOnSheets() {
      for (const m of (sheetPlanes && holesGroup?.children) || []) {
        if (!m.geometry.attributes.aOwn) continue;
        m.geometry.attributes.aOwn.array.fill(sheetUnder(m.geometry.attributes.position.array, m.geometry.index.array, sheetPlanes));
        m.geometry.attributes.aOwn.needsUpdate = true;
      }
    }
    async function loadFlatSheets() {
      if (viewerParams.get('flat') === '0') return;
      const r = await fetch('/scan/holefill/flat.glb?t=' + Date.now()).catch(() => null);
      if (!r || !r.ok) return;
      const { nodes, images, extras } = parseGlb(await r.arrayBuffer());
      const [picture, mask] = await Promise.all(images.map(async (bytes, i) => {
        const tex = await new THREE.TextureLoader().loadAsync(URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' })));
        Object.assign(tex, { colorSpace: THREE.NoColorSpace, flipY: false, generateMipmaps: !i, minFilter: i ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter });
        if (!i) tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
        return tex;
      }));
      sheetFlat = { ...extras, mask };
      setFlatSheets(flatSheets, sheetFlat);
      sheetMesh = window.scanSheets = createFlatSheets({ nodes, planes: extras.planes, picture }, { ...wallPaint, ...flatSheets }, { uShowPaint: showsPaint, uMaxY: patchTop });
      scene.add(sheetMesh);
      sheetPlanes = extras.planes;
      layOnSheets();
      dirty(1000);
    }
    function showHoles(group) {
        holesGroup = group;
        window.scanHoles = holesGroup;
        holesGroup.traverse(m => {
          if (!m.isMesh) return;
          m.userData.isBackingShell = true;
          if (!m.material.isShaderMaterial) m.material.clippingPlanes = [patchClip];
          // kept to the room's outline (?trimfill=0 to compare)
          const [kind, a, b] = m.name.split('__');
          const surface = kind === 'piece' ? b : a;
          if (viewerParams.get('trimfill') !== '0' && m.geometry.index && surface && piecesState.polygon?.length) {
            const kept = patchInRoom(m.geometry.attributes.position.array, m.geometry.index.array, piecesState.polygon, surface);
            if (kept) { m.geometry.setIndex(kept); m.geometry.computeBoundingSphere(); }
            const rim = surface === 'floor' && patchRimToWalls(m.geometry.attributes.position.array, m.geometry.index.array, piecesState.polygon);
            if (rim) m.geometry.setAttribute('position', new THREE.BufferAttribute(rim, 3));
          }
          if (m.userData.packed) return;
          // front side only: from outside the room (dollhouse view) a patch is not drawn, like the scanned wall around it
          m.material = new THREE.MeshBasicMaterial({ map: m.material.map, side: THREE.FrontSide, clippingPlanes: [patchClip] });
          if (m.material.map) m.material.map.colorSpace = THREE.SRGBColorSpace;
        });
        scene.add(holesGroup);
        layOnSheets();
        showBacking = false;
        noBacking = true;
        scene.remove(backingGroup);
        document.getElementById('btn-backing').classList.toggle('active', false);
        for (const m of meshGroup.children) if (m.userData.holeFill) m.visible = false;
        updateHolePatches();
    }
    // ?spots=1 (test): scraps of wall and floor behind a solid piece go before it moves. Off: it opens holes in the walls
    const CLEAN_SPOTS = SOLID_IN_PLACE && viewerParams.get('spots') === '1';
    const spotClean = id => CLEAN_SPOTS && piecesState.on && !!piecesState.rebuilt[id];
    function updateHolePatches() {
      if (!holesGroup) return;
      const moved = new Set(piecesState.items.filter(it => isAway(it) || spotClean(it.scanSourceId)).map(it => it.scanSourceId));
      for (const node of holesGroup.children) {
        const [kind, id, part] = node.name.split('__');
        // under a new floor, no fill of the old floor (a hole's or a moved piece's spot): the new floor shows there
        const oldFloor = !!floorState.choice && (kind === 'hole' ? id === 'floor' : part === 'floor');
        // (a piece's wall patch shows while it stands there too: the wall swelling into it is gone, the patch behind)
        const gone = id.startsWith('stand') && (piecesState.found?.onTop || []).some(thing => moved.has(thing.id) && node.geometry && fillOnTop(thing, node.geometry.attributes.position.array));
        node.visible = !gone && !oldFloor && !(id === 'ceiling' && mode !== 'first') && (kind === 'hole' || (kind === 'piece' && (moved.has(id) || (BULGE_FIX && part?.startsWith('wall')))));
      }
    }
    window.scanPieces = piecesState;
    window.scanFloorState = floorState;
    window.scanWalk = fpState;
    piecesState.rebuild = () => rebuildPieceGroup();
    // Cut the pieces again (after changing a setting from the console)
    piecesState.recut = () => { piecesState.found = null; applyPieces(); return piecesState.found; };
    // Furniture as Gaussian splats, when the scan has them (splats/room.splats; made by cloud/splat-test). ?splats=0: without
    // (a piece fewer photos than SPLAT_MIN_PHOTOS saw, or whose splats came out smeared, keeps its scanned surface; so does one photos cover badly
    // from over SPLAT_MAX_UNSEEN of the room: 0938's drawers, 39%, smeared the view from behind; the next worst is at 32%)
    const SPLAT_MIN_PHOTOS = Number(viewerParams.get('minphotos') ?? 6), SPLAT_MAX_UNSEEN = 0.35;
    const splatState = { layer: null, ids: [], drawn: new Set(), loading: false };
    async function loadSplats() {
      if (splatState.layer || splatState.loading || !WITH_SPLATS || !piecesState.found) return;
      splatState.loading = true;
      const r = await fetch('/scan/splats/room.splats').catch(() => null);
      if (!r || !r.ok) { splatState.none = true; return; }
      const splats = readSplats(await r.arrayBuffer());
      splatState.found = true;
      applyPieces();   // (finds the scraps the splats replace)
      const ids = [...piecesState.found.triangles.keys()].slice(0, 64);
      const all = new Map(ids.map(id => [id, [...piecesState.found.triangles.get(id), ...(piecesState.found.loose?.get(id) || []), ...(piecesState.found.extra?.get(id) || [])]]));
      const t0 = performance.now();
      const { owners, loose } = splatOwners(splats, piecesState.chunks, ids, all, piecesState.polygon, floorFound().height, ceilingHeight, piecesState.scraps);
      splatState.ids = ids;
      splatState.photos = photosPerPiece(splats, owners, ids.length);
      splatState.held = splatsHold(splats, owners, ids.length);
      const views = viewerParams.get('sides') === '0' ? null : await fetch('/scan/splats/views.json').then(r => (r.ok ? r.json() : null)).catch(() => null);
      splatState.views = views && createSplatViews(views, splats, owners, ids.length);
      splatState.unseen = splatState.views && splatsUnseen(splatState.views, ids.length, piecesState.polygon);
      ids.forEach((id, n) => { if (splatState.photos[n] >= SPLAT_MIN_PHOTOS && splatState.held[n].holds && !(splatState.unseen?.[n] > SPLAT_MAX_UNSEEN)) splatState.drawn.add(id); });
      // (after the pieces are judged: the wall's own bits must not count for or against them)
      if (viewerParams.get('wallsplats') !== '1') dropWallBits(splats, owners, loose, piecesState.polygon);
      for (let i = 0; i < owners.length; i++) if (owners[i] && !splatState.drawn.has(ids[owners[i] - 1])) owners[i] = 0;
      splatState.owners = owners; splatState.ownersMs = Math.round(performance.now() - t0);
      splatState.sides = [];
      splatState.splats = splats;   // (until the walls are read: see readWalls)
      splatState.layer = createSplatLayer(splats, owners, () => dirty(100), { uniforms: wallPaint, glsl: WALL_BIT_GLSL });
      window.scanSplats = splatState;
      applyPieces();
      dirty(2000);
    }
    // Walking round a piece must not change its look, moved or not: it is always drawn by splats (its solid model looks
    // worse, also from the sides no photo took). From outside and above (dollhouse, top down) no photo was taken at all:
    // always the solid models. The two are faded over a moment.
    const SIDES_FADE_S = 0.25;
    function chooseSides(dt) {
      if (!splatState.views || !piecesState.group) return;
      for (const outer of piecesState.group.children) {
        const n = splatState.ids.indexOf(outer.userData.item.scanSourceId);
        if (n < 0 || !splatState.drawn.has(splatState.ids[n])) continue;
        const side = splatState.sides[n] ||= { on: null, much: 0 };
        const on = mode === 'first';
        if (side.on === null) side.much = on ? 1 : 0;
        side.on = on;
        const goal = on ? 1 : 0;
        if (side.much !== goal) { side.much = Math.max(0, Math.min(1, side.much + Math.sign(goal - side.much) * dt / SIDES_FADE_S)); dirty(100); }
        splatState.layer.fade(n, side.much);
        outer.userData.solid.visible = side.much < 1;
      }
    }
    function placeSplats() {
      if (!splatState.layer) { loadSplats(); return; }
      splatState.ids.forEach((id, n) => {
        const outer = piecesState.group.children.find(o => o.userData.item?.scanSourceId === id);
        if (outer) outer.updateMatrixWorld(true);
        splatState.layer.place(n, outer ? outer.children[0].matrixWorld : null);
      });
    }
    const cutKeyNow = () => piecesState.found.objects.map(o => o.scanSourceId).filter(id => spotClean(id) || !piecesState.items.some(it => it.scanSourceId === id && !isAway(it))).join();
    function lightSoon() {
      clearTimeout(piecesState.settled);
      piecesState.settled = setTimeout(lightWalls, 250);
    }
    // While a piece is dragged only the places change: nothing is made again, unless one has just left its spot (or is back)
    function movePieceGroup() {
      lightSoon();
      const placed = placedItems(), outers = piecesState.group?.children || [];
      const same = !piecesState.backs && piecesState.cutKey !== undefined && placed.length === outers.length
        && placed.every((it, k) => outers[k].userData.item === it && outers[k].userData.moved === isMovedFromScan(it)) && cutKeyNow() === piecesState.cutKey;
      if (!same) { rebuildPieceGroup(); return; }
      placed.forEach((it, k) => { outers[k].position.set(it.position.x, 0, it.position.z); outers[k].rotation.y = it.rotation - it.scanOrigin.rotation; });
      placeSplats();
      dirty(100);
    }
    function rebuildPieceGroup() {
      // A piece left its spot: cut the floor it stood on again
      if (piecesState.found && piecesState.cutKey !== undefined && cutKeyNow() !== piecesState.cutKey) { piecesState.cutKey = undefined; applyPieces(); return; }
      if (piecesState.group) {
        scene.remove(piecesState.group);
        // each piece's box, grab box and shadow are its own (the scan's surfaces are shared, and stay)
        for (const outer of piecesState.group.children) outer.children.at(-1).traverse(m => { if (m.geometry) { m.geometry.dispose(); m.material.alphaMap?.dispose(); m.material.dispose(); } });
      }
      piecesState.group = new THREE.Group();
      piecesState.items.forEach((item, n) => { if (!item.stored) piecesState.group.add(buildPiece(item, n)); });
      showStorage();
      scene.add(piecesState.group);
      placeSplats();
      if (floorState.mesh && floorState.choice) floorShade();
    }
    // Triangles that stand off the walls, floor and ceiling inside these pieces' spots, per chunk
    function standingIn(items) {
      const spots = items.map(({ scanOrigin: o, dimensions: d }) => ({ x: o.x, z: o.z, c: Math.cos(o.rotation), s: Math.sin(o.rotation), w: d.width / 2 + 0.12, d: d.depth / 2 + 0.12, h: d.height + 0.15 }));
      const poly = piecesState.polygon, ground = floorFound().height;
      const offWall = (x, z) => Math.min(...poly.map((p, i) => { const q = poly[(i + 1) % poly.length], ex = q.x - p.x, ez = q.z - p.z, u = Math.max(0, Math.min(1, ((x - p.x) * ex + (z - p.z) * ez) / (ex * ex + ez * ez || 1))); return Math.hypot(x - p.x - u * ex, z - p.z - u * ez); }));
      return piecesState.chunks.map(c => {
        const P = c.positions, I = c.indices, out = [];
        for (let t = 0; t < I.length / 3; t++) {
          if (c.wallIndices?.[t] === -2) continue;
          const mid = k => (P[I[t * 3] * 3 + k] + P[I[t * 3 + 1] * 3 + k] + P[I[t * 3 + 2] * 3 + k]) / 3;
          const x = mid(0), y = mid(1), z = mid(2);
          if (y > ceilingHeight - 0.1 || !spots.some(b => y < b.h && Math.abs((x - b.x) * b.c - (z - b.z) * b.s) < b.w && Math.abs((x - b.x) * b.s + (z - b.z) * b.c) < b.d)) continue;
          if (y > ground(x, z) + 0.03 && offWall(x, z) > 0.05) out.push(t);
        }
        return out;
      });
    }
    function applyPieces() {
      if (piecesState.group) { scene.remove(piecesState.group); piecesState.group = null; }
      for (const m of meshGroup.children) {
        if (m.userData.allIndices) m.geometry.setIndex(new THREE.BufferAttribute(m.userData.allIndices, 1));
      }
      if (!piecesState.on || !piecesState.chunks.length) { cutFloor(null); refreshPacked(); return; }
      if (!piecesState.found) {
        packed.parts.clear();
        floorState.found = null;
        piecesState.found = segmentScanObjects(piecesState.chunks, piecesState.polygon, ceilingHeight, piecesState.photoLabels || null);
        // bits dropped from a piece that share an edge with the room's own surface are that surface: while the furniture
        // stands in place they stay, or the wall has small holes. ?wallbits=0 hides them as before
        if (SOLID_IN_PLACE && piecesState.found.loose && viewerParams.get('wallbits') !== '0') {
          const gone = piecesState.chunks.map(c => new Uint8Array(c.indices.length / 3));
          for (const m of [piecesState.found.triangles, piecesState.found.loose]) for (const parts of m.values()) for (const p of parts) for (const t of p.triangles) gone[p.chunk][t] = 1;
          const room = piecesState.chunks.map((c, ci) => { const v = new Uint8Array(c.positions.length / 3); gone[ci].forEach((g, t) => { if (!g) for (let k = 0; k < 3; k++) v[c.indices[t * 3 + k]] = 1; }); return v; });
          for (let pass = 0; pass < 3; pass++) for (const [id, parts] of piecesState.found.loose) {
            piecesState.found.loose.set(id, parts.map(part => {
              const I = piecesState.chunks[part.chunk].indices, v = room[part.chunk], back = [];
              const triangles = part.triangles.filter(t => { const n = v[I[t * 3]] + v[I[t * 3 + 1]] + v[I[t * 3 + 2]]; if (n >= 2) back.push(t); return n < 2; });
              for (const t of back) for (let k = 0; k < 3; k++) v[I[t * 3 + k]] = 1;
              return { ...part, triangles };
            }));
          }
        }
        if (piecesState.regroup) {
          const lookup = new Map();
          const num = c => { if (!lookup.has(c)) { const m = new Map(), I = piecesState.chunks[c].indices; for (let t = 0; t < I.length / 3; t++) m.set(I[t * 3] + ',' + I[t * 3 + 1] + ',' + I[t * 3 + 2], t); lookup.set(c, m); } return lookup.get(c); };
          const found = piecesState.found;
          // a whole new list of pieces (found in wide pictures of the scan): nothing of the cut made here is kept
          const anyPiece = found.objects[0];
          if (piecesState.regroupAll) { found.objects = []; for (const m of [found.triangles, found.under]) m.clear(); if (found.loose) found.loose.clear(); }
          else found.objects = found.objects.filter(o => piecesState.regroup[o.id] !== null);
          const grouped = tris => {
            const by = new Map();
            for (const [c, a, b, d] of tris) { const t = piecesState.chunks[c] ? num(c).get(a + ',' + b + ',' + d) : undefined; if (t === undefined) continue; if (!by.has(c)) by.set(c, []); by.get(c).push(t); }
            return [...by].map(([chunk, l]) => ({ chunk, triangles: Uint32Array.from(l) }));
          };
          if (SOLID_IN_PLACE && found.loose) found.loose.set('__regroup_hide__', grouped(piecesState.regroupHide));
          for (const [id, g] of Object.entries(piecesState.regroup)) {
            if (!g) { found.triangles.delete(id); continue; }
            let o = found.objects.find(q => q.id === id);
            // a new piece cut off a scanned one (a chair that was one with its table)
            const src = !o && g.from ? found.objects.find(q => q.id === g.from) : null;
            if (piecesState.regroupAll && anyPiece) { o = { ...anyPiece, id, scanSourceId: id, name: 'Scanned item ' + (found.objects.length + 1), scanOrigin: { ...anyPiece.scanOrigin }, position: { ...anyPiece.position } }; found.objects.push(o); if (g.under?.length) found.under.set(id, grouped(g.under)); }
            else if (src) { o = { ...src, id, scanSourceId: id, name: src.name + ' b', scanOrigin: { ...src.scanOrigin }, position: { ...src.position } }; found.objects.push(o); }
            if (!o) continue;
            o.scanOrigin = { ...o.scanOrigin, ...g.scanOrigin };
            o.position = { ...o.position, x: g.scanOrigin.x, z: g.scanOrigin.z };
            o.rotation = g.scanOrigin.rotation;
            o.dimensions = { ...o.dimensions, ...g.dimensions };
            found.triangles.set(id, grouped(g.tris));
            // scanned parts its solid model lost (thin bars, a top board): drawn with the model. ?extra=0 turns it off
            if (g.extra?.length && viewerParams.get('extra') !== '0') (found.extra ||= new Map()).set(id, grouped(g.extra));
          }
          thingsOnTop(found, piecesState.chunks, piecesState.polygon, ceilingHeight);
        }
        piecesState.items = piecesState.found.objects.map(o => ({ ...o, position: { ...o.position } }));
        try {
          const kept = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
          for (const it of piecesState.items) if (kept[it.scanSourceId]) Object.assign(it, { stored: true, position: { ...it.position, ...kept[it.scanSourceId].position }, rotation: kept[it.scanSourceId].rotation });
        } catch { /* nothing kept */ }
        // photo-outline labels by position: each triangle of the two pieces goes to the piece of the nearest labelled point
        const A = piecesState.assign;
        if (A && A.pieces) {
          const grid = new Map(), key = (x, y, z) => Math.floor(x / 0.04) + ',' + Math.floor(y / 0.04) + ',' + Math.floor(z / 0.04);
          A.points.forEach((p, i) => { const k = key(...p); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i); });
          const near = (x, y, z) => {
            let best = -1, bd = 0.0144;
            const cx = Math.floor(x / 0.04), cy = Math.floor(y / 0.04), cz = Math.floor(z / 0.04);
            for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
              for (const i of grid.get((cx + a) + ',' + (cy + b) + ',' + (cz + c)) || []) {
                const p = A.points[i], d = (p[0] - x) ** 2 + (p[1] - y) ** 2 + (p[2] - z) ** 2;
                if (d < bd) { bd = d; best = i; }
              }
            }
            return best < 0 ? -1 : A.labels[best];
          };
          // ids carry the piece's centre in cm, which can drift a little between builds: fall back to its number
          const byNum = new Map([...piecesState.found.triangles.keys()].map(id => [id.split('-').slice(0, 2).join('-'), id]));
          A.pieces = A.pieces.map(id => piecesState.found.triangles.has(id) ? id : (byNum.get(id.split('-').slice(0, 2).join('-')) || id));
          const lists = A.pieces.map(id => piecesState.found.triangles.get(id));
          if (lists.every(Boolean)) {
            const out = A.pieces.map(() => new Map());
            lists.forEach((parts, own) => {
              for (const part of parts) {
                const ch = piecesState.chunks[part.chunk];
                for (const t of part.triangles) {
                  const i0 = ch.indices[t * 3], i1 = ch.indices[t * 3 + 1], i2 = ch.indices[t * 3 + 2], v = ch.positions;
                  const l = near((v[i0 * 3] + v[i1 * 3] + v[i2 * 3]) / 3, (v[i0 * 3 + 1] + v[i1 * 3 + 1] + v[i2 * 3 + 1]) / 3, (v[i0 * 3 + 2] + v[i1 * 3 + 2] + v[i2 * 3 + 2]) / 3);
                  const to = l < 0 ? own : l;
                  if (!out[to].has(part.chunk)) out[to].set(part.chunk, []);
                  out[to].get(part.chunk).push(t);
                }
              }
            });
            A.pieces.forEach((id, n) => piecesState.found.triangles.set(id, [...out[n]].map(([chunk, l]) => ({ chunk, triangles: Uint32Array.from(l) }))));
          }
        }
      }
      const hidden = piecesState.chunks.map(c => new Uint8Array(c.indices.length / 3));
      const isLeft = id => spotClean(id) || !piecesState.items.some(it => it.scanSourceId === id && !isAway(it));
      const leftSpots = piecesState.found.objects.map(o => o.scanSourceId).filter(isLeft);
      // ghosts (holefill/patches.json): wall and floor coloured from photos with the piece in front go with its spot
      if (!holeGhosts) {
        // [chunk, a, b, c] -> triangle numbers in the (trimmed) chunks
        holeGhosts = {};
        const lookup = new Map();
        const tri = c => { if (!lookup.has(c)) { const m = new Map(), I = piecesState.chunks[c].indices; for (let t = 0; t < I.length / 3; t++) m.set(I[t * 3] + ',' + I[t * 3 + 1] + ',' + I[t * 3 + 2], t); lookup.set(c, m); } return lookup.get(c); };
        for (const [id, list] of Object.entries(holeGhostList)) {
          const by = new Map();
          for (const [c, a, b, d] of list) { const t = piecesState.chunks[c] ? tri(c).get(a + ',' + b + ',' + d) : undefined; if (t === undefined) continue; if (!by.has(c)) by.set(c, []); by.get(c).push(t); }
          holeGhosts[id] = [...by].map(([chunk, l]) => ({ chunk, triangles: Uint32Array.from(l) }));
        }
      }
      const ghostSpots = Object.keys(holeGhosts).filter(isLeft).map(id => (floorState.found?.colourChecked && piecesState.items.some(it => it.scanSourceId === id && it.dimensions.height < LYING_PIECE_M) ? ghostsWithoutThings(piecesState.chunks, floorState.found, holeGhosts[id]) : holeGhosts[id]));
      const cutParts = [...piecesState.found.triangles.values(), ...(piecesState.found.loose ? piecesState.found.loose.values() : []), ...leftSpots.map(id => piecesState.found.under.get(id) || []), ...ghostSpots];
      for (const parts of cutParts) for (const part of parts) for (const t of part.triangles) hidden[part.chunk][t] = 1;
      // and the loose bits each moved piece left floating in its spot (round a mat they are things beside it)
      const strays = strayBits(piecesState.chunks, hidden, piecesState.items.filter(it => isLeft(it.scanSourceId) && !(floorState.found?.colourChecked && it.dimensions.height < LYING_PIECE_M)));
      for (const part of strays) for (const t of part.triangles) hidden[part.chunk][t] = 1;
      // splats draw the furniture whole: the mesh's own scraps in its spots go too, also with the piece in place
      if (splatState.found) {
        const bySplat = piecesState.items.filter(it => !splatState.layer || splatState.drawn.has(it.scanSourceId));
        const scraps = strayBits(piecesState.chunks, hidden, bySplat, { keepFlush: false });
        piecesState.scraps = piecesState.chunks.map(c => new Uint8Array(c.indices.length / 3));
        for (const part of scraps) for (const t of part.triangles) piecesState.scraps[part.chunk][t] = 1;
        // and whatever stands off the walls, floor and ceiling inside a piece's spot
        const key = bySplat.map(it => it.scanSourceId).join();
        if (splatState.standing?.key !== key || splatState.standing.floor !== floorFound()) splatState.standing = { key, floor: floorFound(), of: standingIn(bySplat) };
        splatState.standing.of.forEach((l, ci) => { for (const t of l) if (!hidden[ci][t]) piecesState.scraps[ci][t] = 1; });
        if (splatState.layer) piecesState.scraps.forEach((l, ci) => l.forEach((v, t) => { if (v) hidden[ci][t] = 1; }));
      }
      // and what lay on a mat that has gone, or its own edge, that joined no piece
      const goneItems = piecesState.items.filter(it => isLeft(it.scanSourceId));
      if (goneItems.length && checkFloorColour(floorFound())) return; // (all made again, now that flat things are known)
      if (goneItems.length && floorFound().colourChecked) for (const part of bitsLeftLying(piecesState.chunks, floorFound(), goneItems.map(it => ({ parts: piecesState.found.triangles.get(it.scanSourceId), height: it.dimensions.height })))) for (const t of part.triangles) hidden[part.chunk][t] = 1;
      // and the crumbs of a piece's lower edge on the floor it stood on
      const stoodThere = goneItems.filter(it => it.scanOrigin && it.dimensions.height >= LYING_PIECE_M);
      if (stoodThere.length && floorFound().colourChecked) for (const part of floorScraps(piecesState.chunks, hidden.map((h, c) => h.map((on, t) => on || floorFound().floor[c][t])), stoodThere)) for (const t of part.triangles) hidden[part.chunk][t] = 1;
      // and the wall where it swells out into the furniture against it (?bulge=0 keeps it, for comparing)
      if (BULGE_FIX) {
        const bulges = wallBulges(piecesState.chunks, piecesState.polygon, hidden, piecesState.items, piecesState.wallFill || null);
        for (const part of bulges) for (const t of part.triangles) hidden[part.chunk][t] = 1;
      }
      // and before a clean flat wall every small bit that now ends in an emptied spot: a pipe or a cable goes on past it
      if (sheetFlat) {
        if (!piecesState.chunks[0].sheet) readOnSheets(renderer, sheetFlat, piecesState.chunks);
        const outline = piecesState.polygon;
        const onWall = (x, z) => outline.some((a, i) => segmentDistance({ x, z }, a, outline[(i + 1) % outline.length]) < 0.12);
        const shows = piecesState.chunks.map((c, ci) => c.sheet.triangles.map((on, t) => on || hidden[ci][t]));
        const emptied = piecesState.items.filter(it => isLeft(it.scanSourceId) && !(floorState.found?.colourChecked && it.dimensions.height < LYING_PIECE_M));
        for (const part of strayBits(piecesState.chunks, shows, emptied, { keepFlush: false, onWall })) for (const t of part.triangles) hidden[part.chunk][t] = shows[part.chunk][t] = 1;
        // and furniture's scraps on them
        for (const part of wallScraps(piecesState.chunks, shows, piecesState.found.objects.filter(o => o.scanOrigin && o.dimensions), onWall)) for (const t of part.triangles) hidden[part.chunk][t] = 1;
      }
      // and the scraps all this left loose, anywhere in the room (?scraps=0 keeps them)
      if (viewerParams.get('scraps') !== '0') for (const part of looseScraps(piecesState.chunks, hidden)) for (const t of part.triangles) hidden[part.chunk][t] = 1;
      cutFloor(hidden);
      // Soft edges around the gaps moved pieces left (pieces still in place count as there)
      if (piecesState.feather) {
        const stay = piecesState.chunks.map(c => new Uint8Array(c.indices.length / 3));
        for (const it of piecesState.items) {
          if (isAway(it)) continue;
          for (const part of piecesState.found.triangles.get(it.scanSourceId) || []) for (const t of part.triangles) stay[part.chunk][t] = 1;
        }
        const present = piecesState.chunks.map((c, ci) => {
          const list = [];
          for (let t = 0; t < c.indices.length / 3; t++) if (!hidden[ci][t] || stay[ci][t]) list.push(t);
          return { positions: c.positions, wallIndices: c.wallIndices, indices: pickTriangles(c.indices, list) };
        });
        scanEdgeFade(present).forEach((f, ci) => meshGroup.children[ci]?.geometry.setAttribute('aFade', new THREE.BufferAttribute(f, 1)));
      }
      refreshPacked();
      rebuildPieceGroup();
      piecesState.cutKey = leftSpots.join();
      if (piecesState.edit) document.getElementById('info').textContent = \`\${piecesState.items.length} pieces · press inside a coloured box and drag to move it · R turns it · drag outside the boxes to turn the camera\`;
    }
    // The scanned floor (found once per piece cut), and what is drawn of the scan: not the pieces' triangles (hidden)
    // and, under a new floor, not the scanned floor
    function floorFound() {
      if (!floorState.found) {
        const f = piecesState.found;
        const excluded = f ? trianglesOf(piecesState.chunks, [...f.triangles.values(), ...(f.loose ? f.loose.values() : []), ...(f.extra ? f.extra.values() : [])]) : [];
        floorState.found = findScanFloor(piecesState.chunks, piecesState.polygon, excluded);
        floorState.excluded = excluded;
        floorState.lay = floorLay(piecesState.polygon);
        if (floorState.mirror) floorState.mirror.texture.dispose();
        floorState.mirror = undefined;
        floorState.exposure = scanExposure(piecesState.chunks);
        if (floorState.light) floorState.light.texture.dispose();
        floorState.light = undefined;
      }
      return floorState.found;
    }
    // What the old floor looked like, to take it off the furniture (undefined while the packed room is not ready)
    function floorCut() {
      const found = floorFound();
      if ((floorState.cutOf !== found || floorState.cutChecked !== !!found.colourChecked) && drawable(found.floor)) {
        if (floorState.cut) floorState.cut.texture.dispose();
        floorState.cut = buildFloorCut(renderer, piecesState.chunks, found, piecesState.polygon, drawable);
        floorState.cutOf = found;
        floorState.cutChecked = !!found.colourChecked;
        for (const key of [...packed.parts.keys()]) if (key.endsWith('|floor')) packed.parts.delete(key);
      }
      return floorState.cutOf === found ? floorState.cut : undefined;
    }
    function floorOdds(item) {
      return pieceFloorOdds(renderer, piecesState.chunks, floorCut(), item.scanSourceId, item.dimensions.height, trianglesOf(piecesState.chunks, [piecesState.found.triangles.get(item.scanSourceId)]), drawable);
    }
    // The room's own scan too, under a new floor: scraps of the old one that joined no piece
    function cutRoom() {
      const cut = floorState.choice && floorCut();
      for (const { mesh: { material: m } } of packed.pages || []) {
        if (m.userData.cut === (cut || null)) continue;
        m.userData.cut = cut || null;
        if (cut) cutOldFloor(m, cut, undefined, undefined, true);
        else { m.onBeforeCompile = () => {}; m.customProgramCacheKey = () => 'plain'; }
        m.needsUpdate = true;
      }
    }
    function cutFloor(hidden) {
      const mask = floorState.choice && piecesState.chunks.length ? floorFound().floor : null;
      meshGroup.children.forEach((m, ci) => {
        if (!m.userData.allIndices) return;
        if (!hidden && !mask) { m.geometry.setIndex(new THREE.BufferAttribute(m.userData.allIndices, 1)); return; }
        const n = m.userData.allIndices.length / 3, h = hidden ? hidden[ci] : null, f = mask && !m.userData.holeFill ? mask[ci] : null, keep = [];
        for (let t = 0; t < n; t++) if (!(h && h[t]) && !(f && f[t])) keep.push(t);
        m.geometry.setIndex(new THREE.BufferAttribute(pickTriangles(m.userData.allIndices, keep), 1));
      });
    }
    function floorTex(file) {
      return new Promise(res => new THREE.TextureLoader().load('/flooring/' + file, t => {
        t.colorSpace = THREE.NoColorSpace;
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.generateMipmaps = true;
        t.minFilter = THREE.LinearMipmapLinearFilter;
        t.anisotropy = 8;
        res(t);
      }, undefined, () => res(null)));
    }
    function floorMaps(key) {
      if (!floorState.maps[key]) floorState.maps[key] = (async () => {
        const f = key === 'wood' ? ['wood_floor_diff_1k.jpg', 'wood_floor_nor_gl_1k.jpg', 'wood_floor_rough_1k.jpg'] : ['floor_tiles_04_diff_1k.jpg', 'floor_tiles_04_nor_gl_1k.jpg', 'floor_tiles_04_rough_1k.jpg'];
        const [diffRaw, normal, roughness] = await Promise.all(f.map(floorTex));
        return diffRaw && normal && roughness ? { diffRaw, normal, roughness } : null;
      })();
      return floorState.maps[key];
    }
    // The light the photos saw on the old floor (undefined while the packed room is still being made)
    // [chunks, masks] to draw a per-chunk triangle mask with, each chunk with its picture (the packed pages when FAST;
    // undefined while they are not ready)
    function drawable(mask) {
      if (FAST) {
        if (!packed.pages || packed.busy) return undefined;
        const lists = [];
        piecesState.chunks.forEach((c, ci) => {
          const m = mask[ci];
          if (!m || meshGroup.children[ci].userData.holeFill) return;
          const I = [];
          for (let t = 0; t < m.length; t++) if (m[t]) I.push(c.indices[t * 3], c.indices[t * 3 + 1], c.indices[t * 3 + 2]);
          lists.push([ci, I]);
        });
        const pages = pageIndex(lists).map((idx, n) => {
          const g = packed.pages[n].mesh.geometry;
          return { positions: g.attributes.position.array, uvs: g.attributes.uv.array, vertGains: g.attributes.aVertGain.array, indices: Uint32Array.from(idx), texture: packed.pages[n].tex };
        });
        return [pages, pages.map(p => new Uint8Array(p.indices.length / 3).fill(1))];
      }
      return [piecesState.chunks.map((c, ci) => ({ ...c, texture: meshGroup.children[ci]?.material.uniforms?.uMap?.value || null })), mask];
    }
    // The shade round the furniture that still stands where it was scanned (again whenever a piece leaves or returns)
    function floorShade() {
      const f = piecesState.found, found = floorFound();
      const left = f ? [...f.triangles.keys()].filter(id => !piecesState.items.some(it => it.scanSourceId === id && !isAway(it))) : [];
      const key = left.join() + '|' + !!found.colourChecked;
      if (floorState.shadeOf !== found || floorState.shadeKey !== key) {
        if (floorState.shade) floorState.shade.texture.dispose();
        const gone = f ? trianglesOf(piecesState.chunks, left.flatMap(id => [f.triangles.get(id), f.loose && f.loose.get(id)])) : [];
        floorState.shade = buildFloorShade(piecesState.chunks, [found.floor, found.pieceFloor, gone], piecesState.polygon, found.typical);
        floorState.shadeOf = found;
        floorState.shadeKey = key;
      }
      if (floorState.mesh) floorState.mesh.material.uniforms.uShade.value = floorState.shade.texture;
      return floorState.shade;
    }
    function floorLight(mask) {
      const draw = drawable(mask);
      return draw && buildFloorLightMap(renderer, ...draw, piecesState.polygon);
    }
    // Blankets and clothes lying flat stay with the pieces (and off the floor): only floor-coloured bits go. Once the
    // pictures can be drawn; the pieces and the floor cut are made again after.
    function checkFloorColour(found) {
      if (found.colourChecked || !drawable(found.floor)) return false;
      if (!keepFloorLikePieceFloor(renderer, piecesState.chunks, found, piecesState.polygon, drawable)) return false;
      for (const key of [...packed.parts.keys()]) if (key.endsWith('|floor')) packed.parts.delete(key);
      applyPieces();
      return true;
    }
    async function showFloor() {
      const ticket = ++floorState.shown;
      if (floorState.mesh) { scene.remove(floorState.mesh); floorState.mesh.geometry.dispose(); floorState.mesh.material.dispose(); floorState.mesh = null; }
      if (backFloorMesh) backFloorMesh.visible = !floorState.choice;
      updateHolePatches();
      dirty(500);
      const choice = floorState.choice && FLOORS[floorState.choice];
      if (!choice || !piecesState.chunks.length) return;
      const key = choice.kind === 'tile' ? 'tile' : 'wood';
      const maps = await floorMaps(key);
      if (!maps || ticket !== floorState.shown) return;
      const found = floorFound();
      checkFloorColour(found);
      if (floorState.light === undefined) {
        const light = floorLight(found.floor);
        // the packed room is not there yet: drawn plain now, in its light once it is
        if (light === undefined) setTimeout(() => { if (ticket === floorState.shown) showFloor(); }, 1500);
        else floorState.light = light;
      }
      if (floorState.mirror === undefined) {
        const draw = drawable(roomOnly(piecesState.chunks, [found.floor, floorState.excluded]));
        if (draw) floorState.mirror = buildRoomMirror(renderer, ...draw, piecesState.polygon, found.typical, ceilingHeight);
      }
      const poly = grownOutline(piecesState.polygon, 0.04);
      const shape = new THREE.Shape();
      poly.forEach((p, i) => (i ? shape.lineTo(p.x, -p.z) : shape.moveTo(p.x, -p.z)));
      shape.closePath();
      const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), createScanFloorMaterial({ ...choice, rotation: floorState.turn }, maps, key, floorState.light || null, floorState.exposure, { lay: floorState.lay, shade: floorShade(), mirror: floorState.mirror }));
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.y = found.typical - 0.002;
      floorState.mesh = mesh;
      scene.add(mesh);
      dirty(1000);
    }
    function setFloor(id) {
      if (floorState.choice === id) return;
      floorState.choice = id;
      applyPieces();
      showFloor();
    }

    // Walls and floor, as in the app: click a wall (or take all of them, or the floor), then a colour.
    // colours: each wall's new paint, by its number; before: the room as it was is shown for now
    const surfaces = { open: false, target: '', slot: -1, colours: [], floor: null, before: false, frames: null, map: null, failed: false, pickedAt: 0 };
    window.scanSurfaces = surfaces;
    async function inSteps(steps) {
      let step, until = performance.now() + 8;
      while (!(step = steps.next()).done) if (performance.now() > until) { await new Promise(res => setTimeout(res, 0)); until = performance.now() + (document.hidden ? 400 : 8); }
      return step.value;
    }
    // The light on the walls (core/wallGlow.js), again when a piece was put down elsewhere
    async function lightWalls() {
      if (!surfaces.room) return;
      const places = glowPlaces(placedItems()), key = JSON.stringify([...places]);
      if (surfaces.lit === key) return;
      surfaces.lit = key;
      const t0 = performance.now();
      const run = surfaces.lighting = wallGlowSteps(surfaces.map, surfaces.room, surfaces.frames, ceilingHeight, places);
      await inSteps(function* () { while (surfaces.lighting === run && !run.next().done) yield; }());
      surfaces.glowMs = Math.round(performance.now() - t0);
      dirty(300);
    }
    // What the walls are painted from (core/wallPaint.js), worked out once, a little at a time, when the room stands
    async function readWalls() {
      const wait = ms => new Promise(res => setTimeout(res, ms));
      if (!FAST || !(piecesState.polygon?.length > 2)) return;
      surfaces.frames = wallFrames(piecesState.polygon);
      setWallPaint(wallPaint, surfaces.frames, ceilingHeight, null);
      while (!packed.pages || packed.busy || !piecesState.found || (WITH_SPLATS && !splatState.layer && !splatState.none)) await wait(100);
      try {
        const t0 = performance.now();
        const frames = wallFrames(dragOutline(), piecesState.polygon);
        const openings = await fetch('/scan/rebuilt/openings.json').then(r => (r.ok ? r.json() : null)).catch(() => null);
        surfaces.openings = openings;
        const scan = packed.pages.map(({ mesh, tex }) => ({ geometry: mesh.geometry, texture: tex }));
        const patches = (holesGroup?.children || []).filter(m => m.geometry.attributes.aSlot?.array[0] >= 0).map(m => ({ geometry: m.geometry, texture: m.material.uniforms.uMap.value }));
        const { splats, owners, ids } = splatState;
        const crisp = splats && readPackedSplats(packSplats(splats, owners, ids, []));
        await piecesState.sheets;
        const steps = wallPaintSteps(renderer, scan, patches, frames, ceilingHeight, openings, crisp, sheetMesh && { geometry: sheetMesh.userData.asScan, texture: sheetMesh.material.uniforms.uMap.value, uniforms: flatSheets });
        const map = await inSteps(steps);
        const at = packed.pages[0].mesh.geometry.attributes.uv.array;
        const sections = piecesState.chunks.map((c, ci) => (meshGroup.children[ci].userData.holeFill ? null : { positions: c.positions, uvs: at.subarray(packed.base[ci] * 2, packed.base[ci] * 2 + c.uvs.length), vertGains: c.vertGains, indices: c.indices, textures: packed.pages.map(p => p.tex), page: packed.vertPage[ci] })).filter(Boolean);
        surfaces.room = await inSteps(roomForGlow(renderer, sections, piecesState.found, map, frames, ceilingHeight));
        if (map.smudges) {
          // the packed copy leaves out the specks nobody sees, the layer keeps them: its own numbers
          const from = map.smudges.image.data, to = new Uint8Array(Math.ceil(owners.reduce((n, o) => n + (o ? 1 : 0), 0) / 1024 + 1) * 1024);
          for (let i = 0, kept = 0, seen = 0; i < splats.n; i++) if (owners[i]) { if (splats.colours[i * 4 + 3] > 2) to[kept] = from[seen++]; kept++; }
          map.smudges.dispose();
          map.smudges = new THREE.DataTexture(to, 1024, to.length / 1024, THREE.RedFormat);
          map.smudges.needsUpdate = true;
        }
        splatState.splats = null;
        setWallPaint(wallPaint, frames, ceilingHeight, map);
        Object.assign(surfaces, { frames, map, ms: Math.round(performance.now() - t0) });
        await lightWalls();
      } catch (err) {
        console.warn('The walls stay unpainted', err);
        surfaces.failed = true;
      }
      showPaint();
      showStrip();
    }
    function showPaint() {
      const n = Math.min(PAINT_WALLS, piecesState.polygon.length), data = palette.image.data;
      let any = 0;
      for (let i = 0; i < PAINT_WALLS; i++) {
        const hex = i < n && !surfaces.before && surfaces.map && surfaces.colours[i];
        for (let k = 0; k < 3; k++) data[i * 4 + k] = hex ? parseInt(hex.slice(1 + k * 2, 3 + k * 2), 16) : 0;
        data[i * 4 + 3] = hex ? 255 : 0;
        if (hex) any = 1;
      }
      palette.needsUpdate = true;
      wallPaint.uWallAny.value = any;
      const pick = !surfaces.open || surfaces.before ? -1 : surfaces.target === 'walls' ? ALL_WALLS : surfaces.target === 'wall' ? surfaces.slot : -1;
      if (pick !== wallPaint.uWallPick.value) surfaces.pickedAt = performance.now();
      wallPaint.uWallPick.value = pick;
      showsPaint.value = surfaces.frames && (any || pick >= 0) ? 1 : 0;
      dirty(1200);
    }
    const wallsMeant = () => (surfaces.target === 'walls' ? piecesState.polygon.map((_, i) => i) : surfaces.target === 'wall' ? [surfaces.slot] : []);
    function showStrip() {
      const { target } = surfaces, floor = target === 'floor';
      document.body.classList.toggle('painting', surfaces.open);
      document.getElementById('btn-paint').classList.toggle('active', surfaces.open);
      document.querySelectorAll('[data-target]').forEach(b => b.classList.toggle('active', b.dataset.target === (target || 'wall')));
      document.querySelector('[data-target="wall"]').textContent = target === 'wall' ? 'This wall' : 'One wall';
      document.getElementById('btn-turn').style.display = floor && surfaces.floor ? '' : 'none';
      document.getElementById('btn-was').classList.toggle('active', surfaces.before);
      const cabinet = target === 'wall' && isCabinetWall(piecesState.polygon, ceilingHeight, surfaces.openings, surfaces.slot);
      document.getElementById('paint-note').textContent = !target ? 'Click a wall in the room to choose it'
        : cabinet ? 'This wall is a built-in cabinet, so it keeps its look'
        : floor || surfaces.map ? '' : !FAST || surfaces.failed ? 'The walls of this room could not be read, so they cannot be painted' : 'Getting the walls ready…';
      const now = floor ? surfaces.floor : wallsMeant().map(i => surfaces.colours[i] || null).reduce((a, b) => (a === b ? a : undefined), surfaces.colours[wallsMeant()[0]] || null);
      const list = document.getElementById('paint-list');
      list.replaceChildren(...(target && !cabinet ? [{ id: null, name: 'As it was' }, ...(floor ? floorFinishes : paintColors)] : []).map(c => {
        const b = document.createElement('button'), dot = document.createElement('i'), value = c.id && (floor ? c.id : c.color);
        dot.className = !c.id ? 'was' : !floor ? '' : c.pattern === 'tile' ? 'tile' : 'wood';
        if (c.id) dot.style.backgroundColor = c.color;
        b.append(dot, c.name);
        b.classList.toggle('active', value === now);
        b.onclick = () => choose(value);
        return b;
      }));
    }
    function choose(value) {
      const back = surfaces.before;
      surfaces.before = false;
      if (surfaces.target === 'floor') surfaces.floor = value;
      else for (const i of wallsMeant()) surfaces.colours[i] = value;
      if (back || surfaces.target === 'floor') setFloor(surfaces.floor);
      showPaint();
      showStrip();
    }
    function takeSurface(target, slot = surfaces.slot) {
      Object.assign(surfaces, { open: true, target, slot });
      showPaint();
      showStrip();
    }
    document.getElementById('btn-paint').addEventListener('click', () => {
      if (surfaces.open) { surfaces.open = false; showPaint(); showStrip(); }
      else takeSurface(surfaces.target);
    });
    document.getElementById('btn-paint-close').addEventListener('click', () => { surfaces.open = false; showPaint(); showStrip(); });
    // (one wall: the one chosen before, or the next one clicked)
    document.querySelectorAll('[data-target]').forEach(b => b.addEventListener('click', () => takeSurface(b.dataset.target === 'wall' && surfaces.slot < 0 ? '' : b.dataset.target)));
    document.getElementById('btn-turn').addEventListener('click', () => { floorState.turn = (floorState.turn + 45) % 180; showFloor(); });
    document.getElementById('btn-was').addEventListener('click', () => {
      surfaces.before = !surfaces.before;
      setFloor(surfaces.before ? null : surfaces.floor);
      showPaint();
      showStrip();
    });
    // The wall or floor under the pointer: { target, slot }, or null (furniture, the ceiling, nothing)
    function surfaceAt(e) {
      pointerRay(e);
      const top = patchClip.constant, seen = h => h.point.y <= top && h.object.material.visible !== false;
      const thing = piecesState.on && piecesState.group ? pieceRay.intersectObjects(piecesState.group.children, true).find(h => h.object.userData.piece && seen(h)) : null;
      const room = [...(packed.pages || []).map(p => p.mesh), ...(holesGroup?.children || []).filter(m => m.visible), ...(sheetMesh ? [sheetMesh] : []), ...(floorState.mesh ? [floorState.mesh] : [])];
      for (const h of pieceRay.intersectObjects(room, false)) {
        if (!seen(h)) continue;
        if (thing && thing.distance < h.distance - 0.02) return null;
        if (h.object === floorState.mesh || h.point.y < 0.08) return { target: 'floor' };
        const slot = h.point.y < ceilingHeight - 0.06 && surfaces.frames ? wallAt(surfaces.frames, h.point, surfaces.map) : -1;
        if (slot >= 0) return { target: 'wall', slot };
      }
      return null;
    }
    // A click, not a drag (which looks round)
    let press = null;
    renderer.domElement.addEventListener('pointerdown', e => { press = e.button === 0 && e.isPrimary ? { x: e.clientX, y: e.clientY, at: performance.now() } : null; });
    renderer.domElement.addEventListener('pointerup', e => {
      const still = press && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 5 && performance.now() - press.at < 500;
      press = null;
      const hit = still && surfaceAt(e);
      if (hit) takeSurface(hit.target, hit.slot);
    });
    document.getElementById('btn-pieces').addEventListener('click', e => {
      if (SOLID_IN_PLACE) piecesState.edit = !piecesState.edit;
      else piecesState.on = !piecesState.on;
      e.currentTarget.classList.toggle('active', SOLID_IN_PLACE ? piecesState.edit : piecesState.on);
      applyPieces();
    });
    const pieceRay = new THREE.Raycaster();
    const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    function pointerRay(e) {
      const rect = renderer.domElement.getBoundingClientRect();
      pieceRay.setFromCamera(new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1), camera);
    }
    renderer.domElement.addEventListener('pointerdown', e => {
      if (!piecesState.on || !piecesState.edit || !piecesState.group) return;
      pointerRay(e);
      const hit = pieceRay.intersectObjects(piecesState.group.children, true).find(h => h.object.userData.piece);
      if (!hit) return;
      const item = hit.object.userData.piece.userData.item;
      piecesState.picked = item;
      showStorage();
      // the plane at the height that was grabbed, so the piece stays under the pointer
      floorPlane.constant = SNAP_TO_WALL ? 0 : -hit.point.y;
      const floorHit = new THREE.Vector3();
      pieceRay.ray.intersectPlane(floorPlane, floorHit);
      piecesState.drag = { id: e.pointerId, dx: item.position.x - floorHit.x, dz: item.position.z - floorHit.z, sx: e.clientX, sy: e.clientY, dist: hit.distance, from: poseOf(item), room: roomCheck(item) };
      controls.enabled = false;
      renderer.domElement.setPointerCapture(e.pointerId);
      rebuildPieceGroup();
      e.stopImmediatePropagation();
    }, true);
    renderer.domElement.addEventListener('pointermove', e => {
      const d = piecesState.drag;
      if (!d || e.pointerId !== d.id) return;
      pointerRay(e);
      d.x = e.clientX; d.y = e.clientY;
      const item = piecesState.picked, before = poseOf(item), floorHit = new THREE.Vector3();
      if (mode === 'first' && !SNAP_TO_WALL) {
        // standing in the room the floor is seen almost edge on: sideways follows the pointer, up and down is away and closer
        const k = 2 * d.dist * Math.tan(camera.fov * Math.PI / 360) / renderer.domElement.clientHeight;
        const f = camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize(), r = (e.clientX - d.sx) * k, a = Math.max((d.sy - e.clientY) * k * 2, Math.min(0, 0.8 - d.dist));   // (not past where you stand)
        item.position.x = d.from.position.x - f.z * r + f.x * a;
        item.position.z = d.from.position.z + f.x * r + f.z * a;
      } else {
        if (!pieceRay.ray.intersectPlane(floorPlane, floorHit)) return;
        item.position.x = floorHit.x + d.dx;
        item.position.z = floorHit.z + d.dz;
      }
      carryJoined(placedItems(), item, before, SNAP_TO_WALL ? piecesState.polygon : ANYWHERE);
      if (!SNAP_TO_WALL) keepInRoom(item, before, d.room, Math.hypot(item.position.x - d.from.position.x, item.position.z - d.from.position.z));
      movePieceGroup();
    });
    // A dragged piece goes where the pointer goes and stops at the walls. ?snap=1 is the old way: no stop at the walls,
    // and on letting go it turned its back to the nearest wall and went flush against it from up to a metre away
    const SNAP_TO_WALL = viewerParams.get('snap') === '1';
    const ANYWHERE = [{ x: -1e4, z: -1e4 }, { x: 1e4, z: -1e4 }, { x: 1e4, z: 1e4 }, { x: -1e4, z: 1e4 }];
    // The room's outline for dragging: the scan's own outline, with each wall where its scanned surface is (they lean in by
    // up to some 15 cm), and without a corner that lies behind a scanned inner wall (the outline has only the outer walls)
    function dragOutline() {
      const base = piecesState.polygon, found = piecesState.found;
      if (piecesState.outline?.found === found && piecesState.outline.base === base) return piecesState.outline.poly;
      const n = base.length, area = base.reduce((s, a, i) => s + a.x * base[(i + 1) % n].z - base[(i + 1) % n].x * a.z, 0);
      const poly0 = area > 0 ? base : [...base].reverse();
      const edges = poly0.map((a, i) => { const b = poly0[(i + 1) % n], L = Math.hypot(b.x - a.x, b.z - a.z) || 1, ux = (b.x - a.x) / L, uz = (b.z - a.z) / L; return { a, ux, uz, nx: -uz, nz: ux, L, at: [] }; });   // n points into the room
      const own = piecesState.chunks.map(c => new Uint8Array(c.indices.length / 3));
      for (const m of [found.triangles, found.loose, found.extra]) if (m) for (const parts of m.values()) for (const q of parts) for (const i of q.triangles) own[q.chunk][i] = 1;
      const S = [];   // samples of the room's own surface (x, y, z), about every 4 cm
      piecesState.chunks.forEach((ch, ci) => {
        const P = ch.positions, I = ch.indices;
        for (let i = 0; i < I.length / 3; i++) {
          if (own[ci][i]) continue;
          const [A, B, C] = [0, 1, 2].map(k => I[i * 3 + k] * 3), ux = P[B] - P[A], uy = P[B + 1] - P[A + 1], uz = P[B + 2] - P[A + 2], vx = P[C] - P[A], vy = P[C + 1] - P[A + 1], vz = P[C + 2] - P[A + 2];
          const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, two = Math.hypot(nx, ny, nz);
          if (!two) continue;
          const x = P[A] + (ux + vx) / 3, y = P[A + 1] + (uy + vy) / 3, z = P[A + 2] + (uz + vz) / 3;
          if (y > 0.1 && y < 1.9) for (const e of edges) {
            const d = (x - e.a.x) * e.nx + (z - e.a.z) * e.nz, s = (x - e.a.x) * e.ux + (z - e.a.z) * e.uz;
            if (Math.abs(d) < 0.2 && s > 0 && s < e.L && Math.abs(nx * e.nx + nz * e.nz) > 0.7 * two) e.at.push([d, two]);
          }
          const k = Math.max(1, Math.ceil(Math.max(Math.hypot(ux, uy, uz), Math.hypot(vx, vy, vz)) / 0.04));
          for (let a = 0; a < k; a++) for (let b = 0; a + b < k; b++) { const f = (a + 0.33) / k, g = (b + 0.33) / k; S.push(P[A] + ux * f + vx * g, P[A + 1] + uy * f + vy * g, P[A + 2] + uz * f + vz * g); }
        }
      });
      for (const e of edges) {   // where three quarters of the wall's surface is behind
        e.at.sort((a, b) => a[0] - b[0]);
        const all = e.at.reduce((s, q) => s + q[1], 0);
        let sum = 0;
        e.inset = all < 0.5 ? 0 : Math.max(0, e.at.find(q => (sum += q[1]) >= all * 0.75)[0]);
      }
      const corner = edges.map((e, i) => {   // where edge i-1 and edge i meet once both moved in
        const f = edges[(i + n - 1) % n], cross = f.ux * e.uz - f.uz * e.ux;
        if (Math.abs(cross) < 0.1) return { x: e.a.x + e.nx * e.inset, z: e.a.z + e.nz * e.inset };
        const px = e.a.x + e.nx * e.inset - f.a.x - f.nx * f.inset, pz = e.a.z + e.nz * e.inset - f.a.z - f.nz * f.inset, k = (px * e.uz - pz * e.ux) / cross;
        return { x: f.a.x + f.nx * f.inset + f.ux * k, z: f.a.z + f.nz * f.inset + f.uz * k };
      });
      const CELL = 0.05, poly = [];
      corner.forEach((c, i) => {
        const e = edges[i], f = edges[(i + n - 1) % n], W = Math.floor(e.L / CELL), H = Math.floor(f.L / CELL);
        const cut = Math.abs(e.ux * f.ux + e.uz * f.uz) < 0.2 && cutCorner();
        if (!cut) { poly.push(c); return; }
        const at = (a, b) => ({ x: c.x + e.ux * a - f.ux * b, z: c.z + e.uz * a - f.uz * b });
        poly.push(at(0, cut[1]), at(cut[0], cut[1]), at(cut[0], 0));
        // The biggest rectangle in this corner with nothing scanned in it, if scanned walls stand along both its inner sides
        function cutCorner() {
          const hit = new Uint8Array(W * H), tall = new Uint8Array(W * H);
          for (let s = 0; s < S.length; s += 3) {
            const dx = S[s] - c.x, dz = S[s + 2] - c.z, a = Math.floor((dx * e.ux + dz * e.uz) / CELL), b = Math.floor(-(dx * f.ux + dz * f.uz) / CELL);
            if (a < 0 || b < 0 || a >= W || b >= H) continue;
            hit[b * W + a] = 1;
            if (S[s + 1] > 0.1 && S[s + 1] < 1.9) tall[b * W + a] |= 1 << Math.floor((S[s + 1] - 0.1) / 0.3);
          }
          const sum = new Int32Array((W + 1) * (H + 1));
          for (let b = 0; b < H; b++) for (let a = 0; a < W; a++) sum[(b + 1) * (W + 1) + a + 1] = hit[b * W + a] + sum[b * (W + 1) + a + 1] + sum[(b + 1) * (W + 1) + a] - sum[b * (W + 1) + a];
          let best = null;
          for (let b = 8; b <= H; b++) for (let a = 8; a <= W; a++) if ((!best || a * b > best[0] * best[1]) && sum[b * (W + 1) + a] <= a * b * 0.01) best = [a, b];
          piecesState.cuts = (piecesState.cuts || []).concat([{ corner: i, best }]);
          if (!best) return null;
          const bits = v => { let k = 0; for (; v; v >>= 1) k += v & 1; return k; };
          // a wall: surface at half of the heights or more, up to 20 cm past the side; its place is the middle one
          const side = (len, depth, cell) => {
            const found = [];
            for (let s = 0; s < len; s++) { let v = 0, first = -1; for (let d = -2; d < 4; d++) if (depth + d >= 0) { const q = cell(s, depth + d); if (q) { v |= q; if (first < 0 && bits(v) >= 3) first = depth + d; } } if (first >= 0) found.push(first); }
            found.sort((x, y) => x - y);
            return { part: found.length / len, at: (found[found.length >> 1] + 1) * CELL };
          };
          const A = side(best[1], best[0], (s, d) => d < W ? tall[s * W + d] : 0), B = side(best[0], best[1], (s, d) => d < H ? tall[d * W + s] : 0);
          piecesState.cuts.at(-1).walls = [A, B];
          return A.part >= 0.5 && B.part >= 0.5 ? [A.at, B.at] : null;
        }
      });
      piecesState.outline = { found, base, poly, inset: edges.map(e => e.inset) };
      return poly;
    }
    // Where a floor point is past the walls: the way back in, its length, and which wall. null inside the room
    function pastWall(x, z, poly) {
      let inside = false, best = null;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[j], b = poly[i], dx = b.x - a.x, dz = b.z - a.z;
        if ((a.z > z) !== (b.z > z) && x < a.x + dx * (z - a.z) / dz) inside = !inside;
        const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1)));
        const px = a.x + t * dx - x, pz = a.z + t * dz - z, d = Math.hypot(px, pz);
        if (!best || d < best.d) best = { x: px, z: pz, d, wall: i };
      }
      return inside || best.d < 1e-6 ? null : best;
    }
    // Outline on the floor of what is drawn of a piece (its box if nothing is), in its own frame, a point every 3 cm
    function footprint(item) {
      const outer = piecesState.group.children.find(g => g.userData.item === item), P = [], v = new THREE.Vector3();
      outer.updateMatrixWorld(true);
      const back = outer.matrixWorld.clone().invert();
      outer.traverse(m => {
        if (!m.isMesh || !m.userData.piece || !m.material.visible) return;
        const pos = m.geometry.attributes.position, M = back.clone().multiply(m.matrixWorld);
        for (const i of m.geometry.index ? new Set(m.geometry.index.array) : pos.array.keys()) if (i < pos.count) { v.fromBufferAttribute(pos, i).applyMatrix4(M); P.push([v.x, v.z]); }
      });
      if (!P.length) {
        const r = item.scanOrigin.rotation, c = Math.cos(r), s = Math.sin(r), w = item.dimensions.width / 2, h = item.dimensions.depth / 2;
        for (const [a, b] of [[-w, -h], [w, -h], [w, h], [-w, h]]) P.push([a * c + b * s, b * c - a * s]);
      }
      P.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const half = L => { const h = []; for (const p of L) { while (h.length > 1 && (h.at(-1)[0] - h.at(-2)[0]) * (p[1] - h.at(-2)[1]) - (h.at(-1)[1] - h.at(-2)[1]) * (p[0] - h.at(-2)[0]) <= 0) h.pop(); h.push(p); } h.pop(); return h; };
      const H = [...half(P), ...half(P.reverse())], out = [];
      H.forEach((a, i) => { const b = H[(i + 1) % H.length], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.03)); for (let k = 0; k < n; k++) out.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]); });
      return out;
    }
    // The piece with the small things that go along, and how far each wall already cuts into them
    function roomCheck(item) {
      const parts = [item, ...joinedPieces(item, placedItems())].map(o => [o, footprint(o)]), over = {};
      for (const [x, z] of onFloor(parts)) { const p = pastWall(x, z, dragOutline()); if (p) over[p.wall] = Math.max(over[p.wall] || 0, p.d); }
      return { parts, over };
    }
    function onFloor(parts) {
      return parts.flatMap(([o, F]) => { const r = o.rotation - o.scanOrigin.rotation, c = Math.cos(r), s = Math.sin(r); return F.map(([a, b]) => [o.position.x + a * c + b * s, o.position.z + b * c - a * s]); });
    }
    // Slides a moved piece back until all of it is inside the walls. One that was scanned into a wall comes out of it as
    // it is moved (by as much as it was moved), without a jump
    function keepInRoom(item, before, room, moved) {
      const poly = dragOutline();
      if (!(poly?.length > 2)) return;
      const shift = (x, z) => { for (const [o] of room.parts) o.position = { ...o.position, x: o.position.x + x, z: o.position.z + z }; };
      const c = pastWall(item.position.x, item.position.z, poly);
      if (c) shift(c.x, c.z);
      for (let pass = 0; pass < 60; pass++) {
        let worst = null;
        for (const [x, z] of onFloor(room.parts)) {
          const p = pastWall(x, z, poly), by = p ? p.d - Math.max(0, (room.over[p.wall] || 0) - moved) : 0;
          if (by > 0.001 && (!worst || by > worst.by)) worst = { ...p, by };
        }
        if (!worst) return;
        const k = (worst.by + 0.0005) / worst.d;
        shift(worst.x * k, worst.z * k);
      }
      // no room for it there: it stays where it was
      const now = poseOf(item);
      item.position = { ...before.position };
      item.rotation = before.rotation;
      for (const [o] of room.parts.slice(1)) { const at = carried(o, now, before); o.position = { ...o.position, x: at.x, z: at.z }; o.rotation = at.rotation; }
    }
    const poseOf = item => ({ position: { ...item.position }, rotation: item.rotation });
    // (small things that lay together, a barbell's plates, go along)
    function backToWall(item, before = item && poseOf(item)) {
      if (!item || !isMovedFromScan(item) || !SNAP_TO_WALL) { rebuildPieceGroup(); return; }
      const next = keepBackToWall(item, piecesState.polygon);
      item.position.x = next.position.x;
      item.position.z = next.position.z;
      item.rotation = next.rotation;
      carryJoined(placedItems(), item, before, piecesState.polygon);
      rebuildPieceGroup();
    }
    window.scanBackToWall = backToWall;
    window.scanMoved = movePieceGroup;
    window.scanOutline = dragOutline;
    function endPieceDrag(e) {
      if (!piecesState.drag || e.pointerId !== piecesState.drag.id) return;
      piecesState.drag = null;
      backToWall(piecesState.picked);
      controls.enabled = mode !== 'first';
    }
    renderer.domElement.addEventListener('pointerup', endPieceDrag);
    renderer.domElement.addEventListener('pointercancel', endPieceDrag);
    function saveStorage() {
      const kept = {};
      for (const it of piecesState.items) if (it.stored) kept[it.scanSourceId] = { position: { x: it.position.x, z: it.position.z }, rotation: it.rotation };
      try { localStorage.setItem(STORE_KEY, JSON.stringify(kept)); } catch { /* private mode */ }
    }
    function showStorage() {
      const pill = document.getElementById('storage-pill');
      pill.style.display = piecesState.on && piecesState.found ? '' : 'none';
      document.getElementById('btn-putaway').disabled = !piecesState.picked || !!piecesState.picked.stored;
      const away = piecesState.items.filter(it => it.stored);
      const list = document.getElementById('storage-list');
      list.textContent = away.length ? 'Storage:' : 'Storage empty';
      for (const it of away) {
        const b = document.createElement('button');
        b.textContent = 'Place ' + (it.name || it.scanSourceId);
        b.dataset.place = it.scanSourceId;
        b.onclick = () => placeStored(it);
        list.appendChild(b);
      }
    }
    // put away: out of the room; placed again where it last stood (its spot, if it was never moved)
    window.putAway = item => {
      item = item || piecesState.picked;
      if (!item || item.stored) return;
      for (const it of [item, ...slicesOf(item, placedItems())]) it.stored = true;
      if (piecesState.picked?.stored) piecesState.picked = null;
      saveStorage();
      rebuildPieceGroup();
      lightSoon();
    };
    function placeStored(item) {
      for (const it of [item, ...slicesOf(item, piecesState.items.filter(o => o.stored))]) it.stored = false;
      piecesState.picked = item;
      saveStorage();
      rebuildPieceGroup();
      lightSoon();
    }
    window.placeStored = id => { const it = piecesState.items.find(o => o.scanSourceId === id); if (it) placeStored(it); };
    document.getElementById('btn-putaway').addEventListener('click', () => window.putAway());
    window.addEventListener('keydown', e => {
      if (piecesState.on && piecesState.picked && e.key.toLowerCase() === 'p') window.putAway();
    });
    window.addEventListener('keydown', e => {
      if (!piecesState.on || !piecesState.edit || !piecesState.picked || e.key.toLowerCase() !== 'r') return;
      const before = poseOf(piecesState.picked), room = roomCheck(piecesState.picked);
      piecesState.picked.rotation += e.shiftKey ? -Math.PI / 12 : Math.PI / 12;
      if (SNAP_TO_WALL) { backToWall(piecesState.picked, before); return; }
      carryJoined(placedItems(), piecesState.picked, before, ANYWHERE);
      keepInRoom(piecesState.picked, before, { parts: room.parts, over: {} }, 0);
      if (piecesState.drag) Object.assign(piecesState.drag, { sx: piecesState.drag.x ?? piecesState.drag.sx, sy: piecesState.drag.y ?? piecesState.drag.sy, from: poseOf(piecesState.picked), room: roomCheck(piecesState.picked) });   // (turned while held)
      rebuildPieceGroup();
    });

    for (const m of ['orbit', 'top', 'first']) {
      document.getElementById('btn-' + m).addEventListener('click', () => {
        mode = m;
        for (const k of ['orbit', 'top', 'first']) {
          document.getElementById('btn-' + k).classList.toggle('active', k === m);
        }
        applyModeCamera();
      });
    }
    document.getElementById('btn-wire').addEventListener('click', () => {
      wireframe = !wireframe;
      document.getElementById('btn-wire').classList.toggle('active', wireframe);
      for (const m of materials) m.wireframe = wireframe;
    });
    document.getElementById('btn-backing').addEventListener('click', () => {
      showBacking = !showBacking;
      document.getElementById('btn-backing').classList.toggle('active', showBacking);
      backingGroup.visible = showBacking;
    });
    document.getElementById('btn-clamp').addEventListener('click', () => {
      clampWalk = !clampWalk;
      document.getElementById('btn-clamp').classList.toggle('active', clampWalk);
    });
    document.getElementById('btn-hud').addEventListener('click', () => {
      hudMinimal = !hudMinimal;
      document.body.classList.toggle('hud-minimal', hudMinimal);
      document.getElementById('btn-hud').classList.toggle('active', hudMinimal);
    });
    document.getElementById('btn-reset').addEventListener('click', applyModeCamera);
    document.getElementById('btn-reload').addEventListener('click', loadScan);
    window.addEventListener('keydown', e => {
      const k = e.key.toLowerCase();
      if (k === 'h') {
        document.getElementById('btn-hud').click();
        return;
      }
      keys.add(k);
    });
    window.addEventListener('keyup', e => keys.delete(e.key.toLowerCase()));
    window.addEventListener('resize', () => {
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(window.innerWidth, window.innerHeight);
    });

    // Direct canvas drag look in Walk mode
    let lookPointerId = null;
    let lookStartX = 0, lookStartY = 0, lookStartYaw = 0, lookStartPitch = 0;
    renderer.domElement.addEventListener('pointerdown', e => {
      if (mode !== 'first' || lookPointerId !== null) return;
      lookPointerId = e.pointerId;
      lookStartX = e.clientX;
      lookStartY = e.clientY;
      lookStartYaw = fpState.targetYaw;
      lookStartPitch = fpState.targetPitch;
      renderer.domElement.setPointerCapture(e.pointerId);
    });
    renderer.domElement.addEventListener('pointermove', e => {
      if (mode !== 'first' || e.pointerId !== lookPointerId) return;
      const dx = e.clientX - lookStartX;
      const dy = e.clientY - lookStartY;
      fpState.targetYaw = lookStartYaw - dx * 0.0055;
      fpState.targetPitch = Math.max(-0.92, Math.min(0.92, lookStartPitch - dy * 0.0045));
    });
    function endLookDrag(e) {
      if (e.pointerId !== lookPointerId) return;
      lookPointerId = null;
      if (renderer.domElement.hasPointerCapture(e.pointerId)) {
        renderer.domElement.releasePointerCapture(e.pointerId);
      }
    }
    renderer.domElement.addEventListener('pointerup', endLookDrag);
    renderer.domElement.addEventListener('pointercancel', endLookDrag);

    // Virtual thumbstick
    const joyWrap = document.getElementById('joy-wrap');
    const joyCircle = document.getElementById('joy-circle');
    const joyKnobEl = document.getElementById('joy-knob');
    let joyPointerId = null, joyOriginX = 0, joyOriginY = 0;
    function updateJoy(cx, cy) {
      const maxR = 32;
      let dx = cx - joyOriginX, dy = cy - joyOriginY;
      const mag = Math.hypot(dx, dy);
      if (mag > maxR) { dx = (dx / mag) * maxR; dy = (dy / mag) * maxR; }
      fpState.joyX = dx / maxR;
      fpState.joyY = -dy / maxR;
      joyKnobEl.style.transform = \`translate(\${dx.toFixed(1)}px, \${dy.toFixed(1)}px)\`;
    }
    joyWrap.addEventListener('pointerdown', e => {
      if (joyPointerId !== null) return;
      e.stopPropagation();
      joyPointerId = e.pointerId;
      joyOriginX = e.clientX;
      joyOriginY = e.clientY;
      joyCircle.classList.add('active');
      joyWrap.setPointerCapture(e.pointerId);
      updateJoy(e.clientX, e.clientY);
    });
    joyWrap.addEventListener('pointermove', e => {
      if (e.pointerId !== joyPointerId) return;
      updateJoy(e.clientX, e.clientY);
    });
    function endJoy(e) {
      if (e.pointerId !== joyPointerId) return;
      joyPointerId = null;
      fpState.joyX = 0;
      fpState.joyY = 0;
      joyCircle.classList.remove('active');
      joyKnobEl.style.transform = 'translate(0px, 0px)';
      if (joyWrap.hasPointerCapture(e.pointerId)) joyWrap.releasePointerCapture(e.pointerId);
    }
    joyWrap.addEventListener('pointerup', endJoy);
    joyWrap.addEventListener('pointercancel', endJoy);

    // Vertical height scrubber rail
    const elevRail = document.getElementById('elev-rail');
    const elevBadge = document.getElementById('elev-badge');
    let elevPointerId = null, elevOriginY = 0, elevStartH = 1.48;
    function setElevFromClientY(cy) {
      const rect = elevRail.getBoundingClientRect();
      const { minH, maxH } = eyeRange();
      const localY = Math.max(0, Math.min(116, cy - rect.top - 16));
      const norm = 1 - localY / 116;
      fpState.targetY = Math.max(minH, Math.min(maxH, minH + norm * (maxH - minH)));
      syncElevUI();
    }
    elevRail.addEventListener('dblclick', e => {
      e.stopPropagation();
      const { defH } = eyeRange();
      fpState.targetY = defH;
      syncElevUI();
    });
    elevRail.addEventListener('pointerdown', e => {
      if (elevPointerId !== null) return;
      e.stopPropagation();
      elevPointerId = e.pointerId;
      setElevFromClientY(e.clientY);
      elevOriginY = e.clientY;
      elevStartH = fpState.targetY;
      elevBadge.classList.add('visible');
      elevRail.setPointerCapture(e.pointerId);
    });
    elevRail.addEventListener('pointermove', e => {
      if (e.pointerId !== elevPointerId) return;
      const { minH, maxH } = eyeRange();
      const dy = e.clientY - elevOriginY;
      fpState.targetY = Math.max(minH, Math.min(maxH, elevStartH - (dy / 116) * (maxH - minH)));
      syncElevUI();
    });
    function endElev(e) {
      if (e.pointerId !== elevPointerId) return;
      elevPointerId = null;
      elevBadge.classList.remove('visible');
      if (elevRail.hasPointerCapture(e.pointerId)) elevRail.releasePointerCapture(e.pointerId);
    }
    elevRail.addEventListener('pointerup', endElev);
    elevRail.addEventListener('pointercancel', endElev);

    // While the view or a piece moves the picture may be drawn a little coarser, only if this computer can't keep up
    // otherwise, and sharp again as soon as it rests
    const sharpness = { full: renderer.getPixelRatio(), scale: 1, last: 0, slow: 0, movedAt: 0, camera: '' };
    function setScale(scale) {
      sharpness.scale = scale;
      sharpness.slow = 0;
      renderer.setPixelRatio(sharpness.full * scale);
      dirty(50);
    }
    function keepUp(now) {
      const gap = now - sharpness.last, at = camera.matrixWorld.elements.map(v => v.toFixed(4)).join();
      sharpness.last = now;
      if (at !== sharpness.camera || piecesState.drag) sharpness.movedAt = now;
      sharpness.camera = at;
      if (now - sharpness.movedAt > 250) { if (sharpness.scale < 1) setScale(1); return; }
      if (gap > 400) return;   // (a stop or a hidden tab, not a slow picture)
      sharpness.slow = gap > 28 ? sharpness.slow + 1 : Math.max(0, sharpness.slow - 0.25);
      if (sharpness.slow >= 3 && sharpness.scale > 0.6) setScale(sharpness.scale > 0.8 ? 0.75 : 0.6);
    }
    function animate(now) {
      requestAnimationFrame(animate);
      if (now) keepUp(now);   // (first: a new size empties the canvas, and the frame fills it)
      frame(true);
    }
    // a still picture is not drawn again and again: only while the view moves, just after input or loading, and twice a
    // second in case something else changed
    for (const e of ['pointerdown', 'pointermove', 'pointerup', 'wheel', 'keydown', 'keyup', 'click', 'resize', 'focus']) window.addEventListener(e, ev => { if (e !== 'pointermove' || ev.buttons) dirty(400); }, { capture: true, passive: true });
    const lastView = { key: '', at: 0 };
    function needsDraw() {
      const now = performance.now();
      const key = camera.position.toArray().map(x => x.toFixed(4)).join() + camera.quaternion.toArray().map(x => x.toFixed(5)).join() + camera.fov + camera.aspect;
      if (!FAST || key !== lastView.key || now < dirtyUntil || now - lastView.at > 500) { lastView.key = key; lastView.at = now; return true; }
      return false;
    }
    // one frame on demand, so scripted screenshots work while the tab is in the background
    window.scanFrame = () => frame();
    function frame(ifNeeded) {
      updateHolePatches();
      const nowMs = performance.now();
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - fpState.lastMs) / 1000));
      fpState.lastMs = nowMs;

      if (mode === 'first') {
        let inX = fpState.joyX;
        let inZ = fpState.joyY;
        if (keys.has('d') || keys.has('arrowright')) inX += 1;
        if (keys.has('a') || keys.has('arrowleft')) inX -= 1;
        if (keys.has('w') || keys.has('arrowup')) inZ += 1;
        if (keys.has('s') || keys.has('arrowdown')) inZ -= 1;
        const mag = Math.hypot(inX, inZ);
        if (mag > 0.06) {
          const clampedMag = Math.min(1, mag);
          const norm = Math.min(1, (clampedMag - 0.06) / 0.94);
          const curve = norm * norm;
          const ux = inX / mag;
          const uz = inZ / mag;
          const speed = 2.15 * curve * dt;
          const dx = (Math.cos(fpState.targetYaw) * ux - Math.sin(fpState.targetYaw) * uz) * speed;
          const dz = (-Math.sin(fpState.targetYaw) * ux - Math.cos(fpState.targetYaw) * uz) * speed;
          const stepped = clampWalkStep(fpState.targetX, fpState.targetZ, fpState.targetX + dx, fpState.targetZ + dz, walkPoly, 0.28);
          fpState.targetX = stepped.x;
          fpState.targetZ = stepped.z;
        }
        const { minH, maxH } = eyeRange();
        if (keys.has('e')) {
          fpState.targetY = Math.min(maxH, fpState.targetY + 1.1 * dt);
          syncElevUI();
        }
        if (keys.has('q')) {
          fpState.targetY = Math.max(minH, fpState.targetY - 1.1 * dt);
          syncElevUI();
        }
        fpState.targetY = Math.max(minH, Math.min(maxH, fpState.targetY));
        const posAlpha = 1 - Math.exp(-12 * dt);
        const lookAlpha = 1 - Math.exp(-16 * dt);
        fpState.x += (fpState.targetX - fpState.x) * posAlpha;
        fpState.y += (fpState.targetY - fpState.y) * posAlpha;
        fpState.z += (fpState.targetZ - fpState.z) * posAlpha;
        fpState.yaw += (fpState.targetYaw - fpState.yaw) * lookAlpha;
        fpState.pitch += (fpState.targetPitch - fpState.pitch) * lookAlpha;
        camera.position.set(fpState.x, Math.min(fpState.y, ceilingHeight - 0.25), fpState.z);
        camera.rotation.order = 'YXZ';
        camera.rotation.set(fpState.pitch, fpState.yaw, 0);
      } else {
        controls.update();
      }
      // (a wall lights up for a moment as it is chosen)
      wallPaint.uWallGlow.value = Math.max(0, 1 - (nowMs - surfaces.pickedAt) / 900);
      if (!ifNeeded || needsDraw()) {
        if (splatState.layer) {
          camera.updateMatrixWorld();
          chooseSides(dt);
          splatState.layer.mesh.visible = piecesState.on;
          splatState.layer.mesh.material.uniforms.uMaxY.value = patchClip.constant;
          splatState.layer.update(camera, renderer);
        }
        if (WITH_SPLATS) (splatState.frame ||= createSplatFrame(renderer)).draw(scene, camera, splatState.layer?.mesh);
        else renderer.render(scene, camera);
      }
    }
    loadScan();
    animate();
  </script>
  ${room ? `<script>
    // One address for every room: the switcher remembers the room, and the page reloads by itself once what it shows
    // has changed on disk (and has stopped changing)
    document.querySelectorAll('[data-room]').forEach(b => b.addEventListener('click', () => {
      document.cookie = 'scanRoom=' + b.dataset.room + '; path=/; max-age=31536000; SameSite=Lax';
      const next = new URLSearchParams(location.search);
      next.set('room', b.dataset.room);
      location.href = '/?' + next;
    }));
    let shown = '${room.version}', last = shown;
    setInterval(async () => {
      const v = await fetch('/version/${room.key}').then(r => r.ok ? r.text() : '').catch(() => '');
      if (v && v !== shown && v === last) location.reload();
      if (v) last = v;
    }, 3000);
  </script>` : ''}
</body>
</html>`;
}

// With several rooms, each page asks for its own room's files
function renderHtml(scanId, rooms, room, hasSplats) {
  const html = renderPage(scanId, rooms, room, hasSplats);
  return room ? html.replaceAll("'/scan/", `'/scan/${room.key}/`) : html;
}

// SCAN_PREVIEW_ROOMS="New room=<dir>;first:First room=<dir>" (an optional short ?room= key before the name; dirs under .scan-debug): one address with a room switcher
// One version of a scan is shown: of several dirs of the same scan the last listed stays, under the first one's name
function roomsFromEnv() {
  const listed = (process.env.SCAN_PREVIEW_ROOMS || '').split(';').filter(Boolean).map(entry => {
    const at = entry.indexOf('=');
    const [, short, label] = /^(?:([a-z0-9-]+):)?(.*)$/.exec(entry.slice(0, at).trim());
    const scanId = entry.slice(at + 1).trim();
    return { key: short || label.toLowerCase().replace(/[^a-z0-9]+/g, '-'), label, scanId, dir: path.resolve(process.cwd(), '.scan-debug', scanId) };
  });
  const scans = new Map();
  for (const room of listed) {
    const scan = room.scanId.split('/')[0];
    scans.set(scan, { ...room, label: scans.get(scan)?.label ?? room.label });
  }
  return [...scans.values()];
}

// Checked patches go in holefill_shown; holefill itself is where tests are tried out
async function roomFile(room, rel) {
  if (!rel.startsWith('holefill/')) return rel;
  const checked = 'holefill_shown/' + rel.slice('holefill/'.length);
  return fs.access(path.join(room.dir, checked)).then(() => checked, () => rel);
}

async function roomVersion(room) {
  const files = ['room-preview.json', 'mesh.bin', 'holefill/patches.glb', 'holefill/patches.json', 'holefill/flat.glb', 'rebuilt/pieces.json', 'rebuilt/assign.json', 'rebuilt/photo_labels.json', 'rebuilt/openings.json'];
  const paths = [...await Promise.all(files.map(async f => path.join(room.dir, await roomFile(room, f)))), process.argv[1], path.resolve(APP_DIR, 'src/features/scanspace/core/scanObjects.js')];
  const times = await Promise.all(paths.map(f => fs.stat(f).then(s => Math.round(s.mtimeMs), () => 0)));
  return times.join('-');
}

async function main() {
  const args = process.argv.slice(2);
  const requestedId = args.find(a => !a.startsWith('-')) || '';
  const port = Number(process.env.SCAN_PREVIEW_PORT || 4173);
  const rooms = roomsFromEnv();
  const { scanId, dir: scanDir } = rooms[0] || await findScanDir(requestedId);
  const threeDir = path.resolve(APP_DIR, 'node_modules', 'three');

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${port}`);
      const pathname = decodeURIComponent(reqUrl.pathname);

      if (pathname === '/' || pathname === '/index.html') {
        // ?room=<key> picks the room and is remembered; the cookie is shared by every port on 127.0.0.1
        const asked = rooms.find(r => r.key === reqUrl.searchParams.get('room'));
        const saved = /(?:^|;\s*)scanRoom=([^;]+)/.exec(req.headers.cookie || '')?.[1];
        const room = asked || rooms.find(r => r.key === saved) || rooms[0] || null;
        const hasSplats = await fs.access(path.join(room?.dir || scanDir, 'splats', 'room.splats')).then(() => true, () => false);
        res.writeHead(200, { 'Content-Type': MIME_TYPES['.html'], 'Cache-Control': 'no-store',
          ...(asked ? { 'Set-Cookie': `scanRoom=${asked.key}; Path=/; Max-Age=31536000; SameSite=Lax` } : {}) });
        res.end(renderHtml(room?.scanId || scanId, rooms, room && { ...room, version: await roomVersion(room) }, hasSplats));
        return;
      }
      if (rooms.length && pathname.startsWith('/version/')) {
        const room = rooms.find(r => r.key === pathname.slice('/version/'.length));
        res.writeHead(room ? 200 : 404, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
        res.end(room ? await roomVersion(room) : '');
        return;
      }

      let baseDir = null;
      let relPath = '';
      if (pathname.startsWith('/scan/')) {
        baseDir = scanDir;
        relPath = pathname.slice('/scan/'.length);
        const room = rooms.find(r => relPath.startsWith(r.key + '/'));
        if (room) {
          baseDir = room.dir;
          relPath = await roomFile(room, relPath.slice(room.key.length + 1));
        }
      } else if (/^\/core\/\w+(\.js)?$/.test(pathname)) {
        // The app's own code, in its core or components folder (it asks for its own files with and without '.js')
        const file = pathname.slice('/core/'.length).replace(/\.js$/, '') + '.js';
        const own = path.resolve(APP_DIR, 'src', 'features', 'scanspace');
        baseDir = path.join(own, await fs.access(path.join(own, 'core', file)).then(() => 'core', () => 'components'));
        relPath = file;
      } else if (pathname.startsWith('/flooring/')) {
        baseDir = path.resolve(APP_DIR, 'assets', 'scanspace', 'flooring');
        relPath = pathname.slice('/flooring/'.length);
      } else if (pathname.startsWith('/three/')) {
        baseDir = threeDir;
        relPath = pathname.slice('/three/'.length);
      } else {
        res.writeHead(404);
        res.end('Not found');
        return;
      }

      const resolved = path.resolve(baseDir, relPath);
      if (!resolved.startsWith(baseDir + path.sep) && resolved !== baseDir) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      const data = await fs.readFile(resolved);
      const ext = path.extname(resolved).toLowerCase() || '.js';
      // No caching: a reload always gets the code and scan on disk now
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  });

  // The page is built by this file: with the room switcher, stop when it changes so the loop round it starts the new one
  if (rooms.length) watchFile(process.argv[1], { interval: 2000 }, () => process.exit(0));

  server.listen(port, '127.0.0.1', () => {
    console.log(`ScanSpace preview server running for ${scanId} at http://127.0.0.1:${port}`);
  });
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
