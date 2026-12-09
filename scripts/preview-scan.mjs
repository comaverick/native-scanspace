#!/usr/bin/env node
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';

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

function renderHtml(scanId) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>ScanSpace Local Debug Viewer — ${scanId}</title>
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; height: 100%; overflow: hidden; background: #16181d; color: #f3f4f6; font-family: system-ui, -apple-system, sans-serif; }
    #canvas { width: 100%; height: 100%; display: block; }
    .hud { position: fixed; top: 14px; left: 14px; right: 14px; display: flex; align-items: center; justify-content: space-between; pointer-events: none; gap: 10px; }
    .pill { pointer-events: auto; display: flex; align-items: center; gap: 6px; padding: 6px 10px; border-radius: 999px; background: rgba(24, 26, 32, 0.85); border: 1px solid rgba(255,255,255,0.12); backdrop-filter: blur(12px); }
    button { background: transparent; color: #e5e7eb; border: none; padding: 6px 11px; border-radius: 999px; cursor: pointer; font-weight: 600; font-size: 13px; }
    button.active { background: #e8772e; color: #fff; }
    button:hover:not(.active) { background: rgba(255,255,255,0.08); }
    #info { font-size: 12px; color: #cbd5e1; padding: 0 8px; }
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
  <div class="hud">
    <div class="pill">
      <button id="btn-orbit" class="active">Dollhouse</button>
      <button id="btn-top">Top down</button>
      <button id="btn-first">Walk (WASD)</button>
    </div>
    <div class="pill">
      <button id="btn-wire">Wireframe</button>
      <button id="btn-backing" class="active">Backing</button>
      <button id="btn-reset">Reset</button>
      <button id="btn-reload">Reload Mesh</button>
      <span id="info">Loading ${scanId}...</span>
    </div>
  </div>
  <div id="canvas"></div>

  <script type="module">
    import * as THREE from 'three';
    import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

    const SCAN_VERTEX_SHADER = \`
      precision highp float;
      attribute float aPaintMask;
      attribute float aWallIndex;
      attribute float aWallLuma;
      attribute vec3 aVertGain;
      varying vec2 vUv;
      varying float vWorldY;
      varying float vNormalY;
      varying vec3 vVertGain;
      void main() {
        vUv = uv;
        vWorldY = position.y;
        vNormalY = normal.y;
        vVertGain = aVertGain;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    \`;

    const SCAN_FRAGMENT_SHADER = \`
      precision highp float;
      uniform sampler2D uMap;
      uniform float uMaxY;
      varying vec2 vUv;
      varying float vWorldY;
      varying float vNormalY;
      varying vec3 vVertGain;
      void main() {
        if (vWorldY > uMaxY || (uMaxY < 500.0 && vWorldY > uMaxY - 0.55 && vNormalY < -0.50)) discard;
        vec3 lit = texture2D(uMap, vUv).rgb * vVertGain;
        vec3 over = max(vec3(0.0), lit - 0.85);
        vec3 knee = 0.85 + 0.15 * (over / (0.15 + over));
        vec3 tex = clamp(mix(lit, knee, step(vec3(0.85), lit)), 0.0, 1.0);
        gl_FragColor = vec4(tex, 1.0);
      }
    \`;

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
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    renderer.setSize(window.innerWidth, window.innerHeight);
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#16181d');
    scene.add(new THREE.AmbientLight(0xffffff, 0.92));
    scene.add(new THREE.HemisphereLight(0xf6f3ee, 0xb99d7a, 0.35));
    const camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.05, 80);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;

    let meshGroup = new THREE.Group();
    scene.add(meshGroup);
    let backingGroup = new THREE.Group();
    let backingCeilMesh = null;
    let backingWallMeshes = [];
    scene.add(backingGroup);
    let materials = [];
    let centroid = { x: 2, y: 1.2, z: 2 };
    let ceilingHeight = 2.6;
    let mode = 'orbit';
    let wireframe = false;
    let showBacking = true;
    const keys = new Set();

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
        }
      }

      if (insets.every(v => v <= 0)) return poly;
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
            if (sd >= -0.24 && sd <= 0.85) wideCnt[ci]++;
            else if (sd < -0.24 && sd > -4.0) behindCnt[ci]++;
          }
        }
      }

      const colBandWide = new Int32Array(cols);
      const colHasBehind = new Uint8Array(cols);
      for (let c = 0; c < cols; c++) {
        for (let r = 0; r < rows; r++) {
          if (behindCnt[r * cols + c] >= 2) colHasBehind[c] = 1;
          if (r >= 1 && r < rows - 1) colBandWide[c] += wideCnt[r * cols + c];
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
            let bHit = false;
            for (let dr = -1; dr <= 1 && !bHit; dr++) {
              for (let dc = -1; dc <= 1 && !bHit; dc++) {
                const nr = r + dr, nc = c + dc;
                if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && behindCnt[nr * cols + nc] >= 2) {
                  bHit = true;
                }
              }
            }
            if (bHit) {
              isOpening = true;
            } else if (colBandWide[c] < 3 && cols >= 2) {
              const emptyL = c - 1 >= 0 && colBandWide[c - 1] < 3;
              const emptyR = c + 1 < cols && colBandWide[c + 1] < 3;
              if ((emptyL || emptyR) && colHasBehind[c]) isOpening = true;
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

    function rebuildBackingShell(header, wallBaseColors, roomCeilH, chunks) {
      scene.remove(backingGroup);
      backingGroup = new THREE.Group();
      backingCeilMesh = null;
      backingWallMeshes = [];
      const polyRaw = header?.polygon;
      if (!Array.isArray(polyRaw) || polyRaw.length < 3) {
        scene.add(backingGroup);
        return;
      }
      const minX = Number(header.minX) || 0;
      const minZ = Number(header.minZ) || 0;
      const rawPoly = polyRaw.map(p => ({ x: Number(p[0]) - minX, z: Number(p[1]) - minZ }));
      const poly = fitBackingPolygonToMesh(rawPoly, chunks, roomCeilH);
      const shape = new THREE.Shape();
      poly.forEach((pt, idx) => {
        if (idx === 0) shape.moveTo(pt.x, -pt.z);
        else shape.lineTo(pt.x, -pt.z);
      });
      shape.closePath();

      const floorGeo = new THREE.ShapeGeometry(shape);
      const backFloorMat = new THREE.MeshStandardMaterial({
        color: '#c2b19a',
        roughness: 0.96,
        metalness: 0,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const backFloor = new THREE.Mesh(floorGeo, backFloorMat);
      backFloor.rotation.x = -Math.PI / 2;
      backFloor.position.y = 0.0;
      backFloor.renderOrder = -10;
      backingGroup.add(backFloor);

      const polySign = signedArea2D(poly) >= 0 ? 1 : -1;
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length];
        const dx = b.x - a.x, dz = b.z - a.z;
        const len = Math.hypot(dx, dz);
        if (len < 0.08) continue;
        let wallHex = '#ddd8cf';
        const candHex = Array.isArray(wallBaseColors) ? wallBaseColors[i] : null;
        if (typeof candHex === 'string' && /^#[0-9a-f]{6}$/i.test(candHex)) {
          const r = parseInt(candHex.slice(1, 3), 16) / 255;
          const g = parseInt(candHex.slice(3, 5), 16) / 255;
          const bl = parseInt(candHex.slice(5, 7), 16) / 255;
          const luma = 0.2126 * r + 0.7152 * g + 0.0722 * bl;
          if (luma >= 0.15) wallHex = candHex;
        }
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
      scene.add(backingGroup);
    }

    function applyModeCamera() {
      const maxY = mode === 'first' ? 999.0 : Math.max(1.5, ceilingHeight - 0.18);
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
      controls.target.set(centroid.x, mode === 'first' ? 1.45 : centroid.y * 0.7, centroid.z);
      if (mode === 'orbit') {
        controls.enabled = true;
        camera.position.set(centroid.x + 3.6, 4.2, centroid.z + 3.6);
      } else if (mode === 'top') {
        controls.enabled = true;
        camera.position.set(centroid.x, 7.2, centroid.z + 0.01);
      } else {
        controls.enabled = true;
        camera.position.set(centroid.x, 1.5, centroid.z + 0.6);
        controls.target.set(centroid.x, 1.45, centroid.z - 0.4);
      }
      controls.update();
    }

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
      centroid = parsed.centroid;
      rebuildBackingShell(header, manifest.wallBaseColors, ceilingHeight, parsed.chunks);

      scene.remove(meshGroup);
      meshGroup = new THREE.Group();
      materials = [];
      const texLoader = new THREE.TextureLoader();
      const holeFillTex = makeColorCubeTexture();

      for (const chunk of parsed.chunks) {
        const file = chunk.textureFile || 'kf_0.jpg';
        let tex;
        if (file === 'hole_fill.jpg') {
          tex = holeFillTex;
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
        geo.setIndex(new THREE.BufferAttribute(chunk.indices, 1));
        geo.computeVertexNormals();

        const mat = new THREE.ShaderMaterial({
          uniforms: {
            uMap: { value: tex },
            uMaxY: { value: mode === 'first' ? 999.0 : Math.max(1.5, ceilingHeight - 0.18) }
          },
          vertexShader: SCAN_VERTEX_SHADER,
          fragmentShader: SCAN_FRAGMENT_SHADER,
          wireframe,
          side: mode === 'first' ? THREE.DoubleSide : THREE.FrontSide
        });
        materials.push(mat);
        meshGroup.add(new THREE.Mesh(geo, mat));
      }
      scene.add(meshGroup);
      applyModeCamera();
      document.getElementById('info').textContent =
        \`\${preview.room_name} · \${parsed.chunks.length} chunks · \${Math.round(parsed.totalIndices / 3).toLocaleString()} tris\`;
    }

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
    document.getElementById('btn-reset').addEventListener('click', applyModeCamera);
    document.getElementById('btn-reload').addEventListener('click', loadScan);
    window.addEventListener('keydown', e => keys.add(e.key.toLowerCase()));
    window.addEventListener('keyup', e => keys.delete(e.key.toLowerCase()));
    window.addEventListener('resize', () => {
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(window.innerWidth, window.innerHeight);
    });

    const fwd = new THREE.Vector3();
    const right = new THREE.Vector3();
    function animate() {
      requestAnimationFrame(animate);
      if (mode === 'first' && keys.size > 0) {
        camera.getWorldDirection(fwd);
        fwd.y = 0;
        if (fwd.lengthSq() > 1e-4) fwd.normalize();
        right.crossVectors(fwd, camera.up).normalize();
        const spd = 0.045;
        const delta = new THREE.Vector3();
        if (keys.has('w') || keys.has('arrowup')) delta.addScaledVector(fwd, spd);
        if (keys.has('s') || keys.has('arrowdown')) delta.addScaledVector(fwd, -spd);
        if (keys.has('d') || keys.has('arrowright')) delta.addScaledVector(right, spd);
        if (keys.has('a') || keys.has('arrowleft')) delta.addScaledVector(right, -spd);
        if (keys.has('e')) delta.y += spd;
        if (keys.has('q')) delta.y -= spd;
        camera.position.add(delta);
        controls.target.add(delta);
      }
      controls.update();
      renderer.render(scene, camera);
    }
    loadScan();
    animate();
  </script>
</body>
</html>`;
}

async function main() {
  const args = process.argv.slice(2);
  const requestedId = args.find(a => !a.startsWith('-')) || '';
  const port = Number(process.env.SCAN_PREVIEW_PORT || 4173);
  const { scanId, dir: scanDir } = await findScanDir(requestedId);
  const threeDir = path.resolve(process.cwd(), 'node_modules', 'three');

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${port}`);
      const pathname = decodeURIComponent(reqUrl.pathname);

      if (pathname === '/' || pathname === '/index.html') {
        res.writeHead(200, { 'Content-Type': MIME_TYPES['.html'] });
        res.end(renderHtml(scanId));
        return;
      }

      let baseDir = null;
      let relPath = '';
      if (pathname.startsWith('/scan/')) {
        baseDir = scanDir;
        relPath = pathname.slice('/scan/'.length);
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
      const ext = path.extname(resolved).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  });

  server.listen(port, '127.0.0.1', () => {
    console.log(`ScanSpace preview server running for ${scanId} at http://127.0.0.1:${port}`);
  });
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
