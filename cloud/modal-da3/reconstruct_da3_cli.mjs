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
// As textures they only fill what the texture photos see badly or not at all (the grey patches); 0 turns that off
const GEO_TEXTURE_WEIGHT = Number(process.env.SCANSPACE_GEO_TEXTURE_WEIGHT ?? 0.3);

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
    // Its JPEG is the upright photo, the same region as the model's unpadded width (as keyframes)
    uvIsUnpadded: true,
    cropX0: 0,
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

/**
 * The room outline and ceiling as the cloud mesh shows them. Each wall moves to the mesh's own wall surface (the
 * strongest band of room-facing vertical surface near the phone's wall line); the ceiling comes from the mesh's
 * downward-facing surface near the top. A wall or the ceiling without clear evidence keeps the phone's value.
 * Returns null when nothing changed by at least 1 cm.
 */
function fitRoomToMesh(mesh, polygon, floorY, ceilingHeight, depthInputs, phoneCeiling = ceilingHeight) {
  const n = polygon.length;
  if (n < 3 || n > 16) return null;
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const a = polygon[i], b = polygon[(i + 1) % n];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  const sign = area2 >= 0 ? 1 : -1;
  const V = mesh.vertices, N = mesh.normals;
  const vCount = V.length / 3;
  const BIN = 0.01, REACH = 0.35;
  // A wall the phone only guessed can sit far outside the room (194c0d84: 1.2 m): with nothing near it, look up to
  // GUESS_REACH further in for the real wall
  const GUESS_REACH = 1.6;
  const lines = [];
  const wallShifts = [];
  for (let i = 0; i < n; i++) {
    const a = polygon[i], b = polygon[(i + 1) % n];
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    const dirX = dx / len, dirZ = dz / len;
    const inX = sign >= 0 ? -dirZ : dirZ, inZ = sign >= 0 ? dirX : -dirX;
    const minVotes = Math.max(150, len * 120);
    const search = (lo, hi, strongShare = 0.6) => {
      const NB = Math.round((hi - lo) / BIN) + 1;
      const hist = new Float32Array(NB);
      let votes = 0;
      for (let v = 0; v < vCount; v++) {
        const o = v * 3;
        const y = V[o + 1];
        if (y < floorY + 0.4 || y > floorY + ceilingHeight - 0.25) continue;
        if (N[o] * inX + N[o + 2] * inZ < 0.85) continue; // faces into the room, like this wall
        const rx = V[o] - a[0], rz = V[o + 2] - a[1];
        const along = rx * dirX + rz * dirZ;
        if (along < 0.25 || along > len - 0.25) continue; // away from the corners
        const d = rx * inX + rz * inZ; // + is into the room
        if (d < lo || d > hi) continue;
        hist[Math.round((d - lo) / BIN)] += 1;
        votes++;
      }
      // Smoothed peak; the wall is the outermost strong band (furniture fronts stand further in)
      const sm = new Float32Array(NB);
      for (let j = 0; j < NB; j++) {
        let acc = 0;
        for (let t = -2; t <= 2; t++) acc += hist[Math.min(NB - 1, Math.max(0, j + t))] * (3 - Math.abs(t));
        sm[j] = acc / 9;
      }
      let peak = 0;
      for (let j = 1; j < NB; j++) if (sm[j] > sm[peak]) peak = j;
      let pick = peak;
      for (let j = 0; j < peak; j++) {
        if (sm[j] >= strongShare * sm[peak] && (j === 0 || sm[j] >= sm[j - 1]) && (j === NB - 1 || sm[j] >= sm[j + 1])) { pick = j; break; }
      }
      return { votes, shift: lo + pick * BIN };
    };
    let found = search(-REACH, REACH);
    let guessed = false;
    if (found.votes < minVotes) {
      // Far from the guess, stray depth spills are nearly as dense as the wall: only a band close to the strongest counts
      const far = search(-REACH, GUESS_REACH, 0.85);
      if (far.votes >= minVotes) { found = far; guessed = true; }
    }
    const shift = found.votes >= minVotes ? found.shift : 0;
    wallShifts.push({ wall: i, shiftM: Math.round(shift * 1000) / 1000, votes: found.votes, ...(guessed ? { searchedFar: true } : {}) });
    lines.push({ px: a[0] + inX * shift, pz: a[1] + inZ * shift, dirX, dirZ });
  }
  const fitted = [];
  for (let i = 0; i < n; i++) {
    const l1 = lines[(i + n - 1) % n], l2 = lines[i];
    const det = l1.dirX * l2.dirZ - l1.dirZ * l2.dirX;
    if (Math.abs(det) < 0.2) { fitted.push([l2.px, l2.pz]); continue; } // nearly parallel: keep this wall's own point
    const t = ((l2.px - l1.px) * l2.dirZ - (l2.pz - l1.pz) * l2.dirX) / det;
    fitted.push([l1.px + l1.dirX * t, l1.pz + l1.dirZ * t]);
  }
  // Ceiling: downward-facing depth points at least 1.9 m up, before anything above the phone's ceiling was dropped
  // (the mesh itself stops at the phone's value)
  const ys = [];
  for (const input of depthInputs || []) {
    const P = input.points, Nk = input.kf.worldNormals, M = input.validMask;
    for (let j = 0; j < M.length; j++) {
      if (!M[j] || Nk[j * 3 + 1] > -0.85) continue;
      const y = P[j * 3 + 1] - floorY;
      if (y >= 1.9 && y <= 4.0) ys.push(y);
    }
  }
  let ceiling = ceilingHeight;
  let ceilingVotes = ys.length;
  if (ys.length >= 400) {
    const hist = new Map();
    for (const y of ys) { const k = Math.round(y / 0.02); hist.set(k, (hist.get(k) || 0) + 1); }
    let best = 0, bestK = 0;
    for (const [k, c] of hist) {
      const c3 = c + (hist.get(k - 1) || 0) + (hist.get(k + 1) || 0);
      if (c3 > best) { best = c3; bestK = k; }
    }
    if (best >= 250) ceiling = bestK * 0.02;
  }
  const moved = fitted.some((p, i) => Math.hypot(p[0] - polygon[i][0], p[1] - polygon[i][1]) >= 0.01);
  if (!moved && Math.abs(ceiling - phoneCeiling) < 0.01) return null;
  return {
    polygon: fitted.map(p => [Math.round(p[0] * 1000) / 1000, Math.round(p[1] * 1000) / 1000]),
    ceilingHeight: Math.round(ceiling * 100) / 100,
    fromPolygon: polygon.map(p => [Math.round(p[0] * 1000) / 1000, Math.round(p[1] * 1000) / 1000]),
    fromCeilingHeight: phoneCeiling,
    wallShifts,
    ceilingVotes,
  };
}

/**
 * How far (m) the mesh's floor lies above the phone's floorY. The phone's guess can be 10 cm off when its tracking
 * drifted (bd02593c), and all that comes after takes floorY for the floor: the floor is then cut out as part of the
 * furniture. 0: the guess is good (the app follows a floor up to 3 cm off by itself), or no floor is seen.
 */
function floorLiftOf(mesh, floorY) {
  const BIN = 0.01, REACH = 0.4, LEVEL = 0.95;
  const MIN_LIFT = 0.03, MIN_AREA = 1.0;
  // The floor is the lowest level with at least this share of the widest one's area (a low bed can be wider), and of the
  // levels up to SAME above it the widest: photos that disagree leave a second layer a few cm under the floor. Where they
  // disagree so much that no level holds two thirds of the floor, the phone's guess stays (09385e1f: 50%; bd02593c: 94%)
  const SHARE = 0.3, SAME = 0.1, AGREE = 2 / 3;
  const V = mesh.vertices, I = mesh.indices;
  const n = Math.round(2 * REACH / BIN);
  const area = new Float64Array(n);
  for (let t = 0; t + 2 < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const h = (V[a + 1] + V[b + 1] + V[c + 1]) / 3 - floorY;
    if (Math.abs(h) >= REACH) continue;
    const ux = V[b] - V[a], uy = V[b + 1] - V[a + 1], uz = V[b + 2] - V[a + 2];
    const vx = V[c] - V[a], vy = V[c + 1] - V[a + 1], vz = V[c + 2] - V[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const size = Math.hypot(nx, ny, nz);
    if (!(ny > LEVEL * size)) continue;
    area[Math.min(n - 1, Math.floor((h + REACH) / BIN))] += size / 2;
  }
  // What lies within 2.5 cm of each height
  const band = area.map((_, i) => { let s = 0; for (let j = Math.max(0, i - 2); j <= Math.min(n - 1, i + 2); j++) s += area[j]; return s; });
  const widest = Math.max(...band);
  if (widest < MIN_AREA) return 0;
  const lowest = band.findIndex(a => a >= SHARE * widest);
  const near = band.slice(lowest, lowest + Math.round(SAME / BIN) + 1);
  const at = lowest + near.indexOf(Math.max(...near));
  let sum = 0, weight = 0;
  for (let j = Math.max(0, at - 2); j <= Math.min(n - 1, at + 2); j++) { sum += area[j] * ((j + 0.5) * BIN - REACH); weight += area[j]; }
  const lift = sum / weight;
  const reach = Math.round(SAME / BIN);
  const all = area.slice(Math.max(0, at - reach), at + reach + 1).reduce((s, a) => s + a, 0);
  console.error(`[floor] ${(lift * 100).toFixed(1)} cm from the phone's guess (${weight.toFixed(1)} of ${all.toFixed(1)} m2)`);
  return Math.abs(lift) < MIN_LIFT || weight < AGREE * all ? 0 : Math.round(lift * 1000) / 1000;
}

function writePly(file, mesh) {
  const nv = mesh.vertices.length / 3, nf = mesh.indices.length / 3;
  const head = `ply\nformat binary_little_endian 1.0\nelement vertex ${nv}\nproperty float x\nproperty float y\nproperty float z\nproperty float nx\nproperty float ny\nproperty float nz\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nelement face ${nf}\nproperty list uchar int vertex_indices\nend_header\n`;
  const vb = Buffer.alloc(nv * 27), fb = Buffer.alloc(nf * 13);
  for (let v = 0; v < nv; v++) {
    const o = v * 27;
    for (let k = 0; k < 3; k++) {
      vb.writeFloatLE(mesh.vertices[v * 3 + k], o + k * 4);
      vb.writeFloatLE(mesh.normals[v * 3 + k], o + 12 + k * 4);
      vb.writeUInt8(Math.max(0, Math.min(255, Math.round(mesh.colors[v * 3 + k] * 255))), o + 24 + k);
    }
  }
  for (let f = 0; f < nf; f++) {
    fb.writeUInt8(3, f * 13);
    for (let k = 0; k < 3; k++) fb.writeInt32LE(mesh.indices[f * 3 + k], f * 13 + 1 + k * 4);
  }
  return fs.writeFile(file, Buffer.concat([Buffer.from(head, 'ascii'), vb, fb]));
}

async function readPly(file) {
  const buf = await fs.readFile(file);
  const end = buf.indexOf('end_header\n') + 'end_header\n'.length;
  const lines = buf.subarray(0, end).toString('ascii').split('\n');
  const SIZE = { char: 1, uchar: 1, int8: 1, uint8: 1, short: 2, ushort: 2, int16: 2, uint16: 2, int: 4, uint: 4, int32: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8 };
  const read = (type, o) => {
    switch (type) {
      case 'char': case 'int8': return buf.readInt8(o);
      case 'uchar': case 'uint8': return buf.readUInt8(o);
      case 'short': case 'int16': return buf.readInt16LE(o);
      case 'ushort': case 'uint16': return buf.readUInt16LE(o);
      case 'int': case 'int32': return buf.readInt32LE(o);
      case 'uint': case 'uint32': return buf.readUInt32LE(o);
      case 'float': case 'float32': return buf.readFloatLE(o);
      default: return buf.readDoubleLE(o);
    }
  };
  const elements = [];
  for (const line of lines) {
    const w = line.trim().split(/\s+/);
    if (w[0] === 'element') elements.push({ name: w[1], count: Number(w[2]), props: [] });
    else if (w[0] === 'property') elements[elements.length - 1].props.push(w[1] === 'list' ? { list: true, countType: w[2], type: w[3], name: w[4] } : { type: w[1], name: w[2] });
  }
  let o = end;
  const out = {};
  for (const el of elements) {
    if (el.name === 'vertex') {
      const vertices = new Float32Array(el.count * 3), normals = new Float32Array(el.count * 3), colors = new Float32Array(el.count * 3).fill(0.6);
      for (let i = 0; i < el.count; i++) {
        for (const pr of el.props) {
          const val = read(pr.type, o);
          o += SIZE[pr.type];
          const k = { x: 0, y: 1, z: 2 }[pr.name];
          if (k !== undefined) vertices[i * 3 + k] = val;
          const kn = { nx: 0, ny: 1, nz: 2 }[pr.name];
          if (kn !== undefined) normals[i * 3 + kn] = val;
          const kc = { red: 0, green: 1, blue: 2 }[pr.name];
          if (kc !== undefined) colors[i * 3 + kc] = pr.type.includes('char') || pr.type.includes('int8') ? val / 255 : val;
        }
      }
      Object.assign(out, { vertices, normals, colors });
    } else if (el.name === 'face') {
      const indices = new Uint32Array(el.count * 3);
      for (let i = 0; i < el.count; i++) {
        for (const pr of el.props) {
          if (!pr.list) { o += SIZE[pr.type]; continue; }
          const n = read(pr.countType, o);
          o += SIZE[pr.countType];
          for (let k = 0; k < n; k++) {
            const val = read(pr.type, o);
            o += SIZE[pr.type];
            if (k < 3) indices[i * 3 + k] = val;
          }
        }
      }
      out.indices = indices;
    }
  }
  return out;
}

/**
 * Furniture pieces rebuilt as smooth closed surfaces (piece_poisson.py, run as SCANSPACE_POISSON_CMD): the pieces are
 * found with the app's own code on the fused mesh, the Python step replaces each piece's triangles. Any failure keeps
 * the mesh as it was.
 */
async function rebuildPiecesSmooth(fusedMesh, { polygon, floorY, ceilingHeight, minX, minZ, coreDir, cmd }) {
  const { segmentScanObjects } = await import(pathToFileURL(path.join(coreDir, 'scanObjects.js')).href);
  const nv = fusedMesh.vertices.length / 3;
  const positions = new Float32Array(nv * 3);
  for (let v = 0; v < nv; v++) {
    positions[v * 3] = fusedMesh.vertices[v * 3] - minX;
    positions[v * 3 + 1] = fusedMesh.vertices[v * 3 + 1] - floorY;
    positions[v * 3 + 2] = fusedMesh.vertices[v * 3 + 2] - minZ;
  }
  const chunk = { positions, indices: fusedMesh.indices, wallIndices: new Float32Array(nv).fill(-1) };
  const poly = polygon.map(([x, z]) => ({ x: x - minX, z: z - minZ }));
  const found = segmentScanObjects([chunk], poly, ceilingHeight);
  let area2 = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  const walls = polygon.map((a, i) => {
    const b = polygon[(i + 1) % polygon.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const dx = (b[0] - a[0]) / len, dz = (b[1] - a[1]) / len;
    return area2 >= 0 ? [a[0], a[1], -dz, dx] : [a[0], a[1], dz, -dx];
  });
  const pieces = found.objects.map(o => ({
    tris: (found.triangles.get(o.id) || []).flatMap(part => Array.from(part.triangles)),
    x: o.scanOrigin.x + minX,
    z: o.scanOrigin.z + minZ,
    rotation: o.scanOrigin.rotation,
    width: o.dimensions.width,
    depth: o.dimensions.depth,
    height: o.dimensions.height,
  }));
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'scanspace_poisson_'));
  try {
    const inPly = path.join(dir, 'in.ply'), outPly = path.join(dir, 'out.ply'), spec = path.join(dir, 'pieces.json');
    await writePly(inPly, fusedMesh);
    await fs.writeFile(spec, JSON.stringify({ floorY, walls, pieces }));
    const { execFileSync } = await import('node:child_process');
    const [exe, ...pre] = cmd.split(' ').filter(Boolean);
    const summary = execFileSync(exe, [...pre, inPly, spec, outPly], { encoding: 'utf8', timeout: 240000, maxBuffer: 1 << 24 });
    const rebuilt = await readPly(outPly);
    if (!rebuilt.indices?.length) throw new Error('empty rebuild');
    console.error('[poisson]', summary.trim().split('\n').pop());
    return { ...fusedMesh, ...rebuilt };
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Snap shards back onto flat surfaces. A vertex whose neighbourhood (FLAT_R) is mostly one plane (FLAT_SHARE of the
 * points within FLAT_TOL of it) moves onto that plane; at corners and on clutter no plane holds most points, so edges
 * and real bumps stay. Fixes the flecks on cabinet sides, shelf boards and doors from noisy depth.
 */
const FLAT_R = Number(process.env.SCANSPACE_FLAT_R ?? 0.07);
const FLAT_TOL = Number(process.env.SCANSPACE_FLAT_TOL ?? 0.012);
const FLAT_SHARE = Number(process.env.SCANSPACE_FLAT_SHARE ?? 0.7);
const FLAT_MAX_MOVE = 0.08;
function smallestEigenvector(c) {
  // Jacobi on a symmetric 3x3 [xx, xy, xz, yy, yz, zz]
  const a = [[c[0], c[1], c[2]], [c[1], c[3], c[4]], [c[2], c[4], c[5]]];
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 12; sweep++) {
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(a[p][q]) < 1e-15) continue;
      const th = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
      const cs = 1 / Math.sqrt(t * t + 1), sn = t * cs;
      for (let k = 0; k < 3; k++) {
        const akp = a[k][p], akq = a[k][q];
        a[k][p] = cs * akp - sn * akq; a[k][q] = sn * akp + cs * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p][k], aqk = a[q][k];
        a[p][k] = cs * apk - sn * aqk; a[q][k] = sn * apk + cs * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k][p], vkq = v[k][q];
        v[k][p] = cs * vkp - sn * vkq; v[k][q] = sn * vkp + cs * vkq;
      }
    }
  }
  let m = 0;
  for (let i = 1; i < 3; i++) if (a[i][i] < a[m][m]) m = i;
  return [v[0][m], v[1][m], v[2][m]];
}
export function flattenFlatFaces(mesh) {
  const V = mesh.vertices;
  const n = V.length / 3;
  const cell = FLAT_R;
  const grid = new Map();
  const key = (x, y, z) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  for (let i = 0; i < n; i++) {
    const k = key(V[i * 3], V[i * 3 + 1], V[i * 3 + 2]);
    let list = grid.get(k);
    if (!list) grid.set(k, (list = []));
    list.push(i);
  }
  const out = new Float32Array(V);
  const nb = [];
  let moved = 0;
  for (let i = 0; i < n; i++) {
    const x = V[i * 3], y = V[i * 3 + 1], z = V[i * 3 + 2];
    const gx = Math.floor(x / cell), gy = Math.floor(y / cell), gz = Math.floor(z / cell);
    nb.length = 0;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const list = grid.get(`${gx + dx},${gy + dy},${gz + dz}`);
      if (!list) continue;
      for (const j of list) {
        const ex = V[j * 3] - x, ey = V[j * 3 + 1] - y, ez = V[j * 3 + 2] - z;
        if (ex * ex + ey * ey + ez * ez <= FLAT_R * FLAT_R) nb.push(j);
      }
    }
    if (nb.length < 12) continue;
    // Robust plane: weighted PCA, reweighted by distance to the last plane
    let w = null, cx = 0, cy = 0, cz = 0, nrm = null;
    for (let it = 0; it < 3; it++) {
      let sw = 0; cx = 0; cy = 0; cz = 0;
      for (let k = 0; k < nb.length; k++) {
        const wk = w ? w[k] : 1, j = nb[k];
        sw += wk; cx += wk * V[j * 3]; cy += wk * V[j * 3 + 1]; cz += wk * V[j * 3 + 2];
      }
      cx /= sw; cy /= sw; cz /= sw;
      const c = [0, 0, 0, 0, 0, 0];
      for (let k = 0; k < nb.length; k++) {
        const wk = w ? w[k] : 1, j = nb[k];
        const ex = V[j * 3] - cx, ey = V[j * 3 + 1] - cy, ez = V[j * 3 + 2] - cz;
        c[0] += wk * ex * ex; c[1] += wk * ex * ey; c[2] += wk * ex * ez; c[3] += wk * ey * ey; c[4] += wk * ey * ez; c[5] += wk * ez * ez;
      }
      nrm = smallestEigenvector(c);
      w = new Float32Array(nb.length);
      for (let k = 0; k < nb.length; k++) {
        const j = nb[k];
        const d = (V[j * 3] - cx) * nrm[0] + (V[j * 3 + 1] - cy) * nrm[1] + (V[j * 3 + 2] - cz) * nrm[2];
        const r = d / FLAT_TOL;
        w[k] = 1 / (1 + r * r * r * r);
      }
    }
    let inl = 0;
    for (let k = 0; k < nb.length; k++) {
      const j = nb[k];
      const d = (V[j * 3] - cx) * nrm[0] + (V[j * 3 + 1] - cy) * nrm[1] + (V[j * 3 + 2] - cz) * nrm[2];
      if (Math.abs(d) <= FLAT_TOL) inl++;
    }
    if (inl < FLAT_SHARE * nb.length) continue;
    const d = (x - cx) * nrm[0] + (y - cy) * nrm[1] + (z - cz) * nrm[2];
    if (Math.abs(d) > FLAT_MAX_MOVE) continue;
    out[i * 3] = x - d * nrm[0]; out[i * 3 + 1] = y - d * nrm[1]; out[i * 3 + 2] = z - d * nrm[2];
    if (Math.abs(d) > FLAT_TOL) moved++;
  }
  // Normals again, area-weighted, keeping each vertex's old side
  const I = mesh.indices;
  const N = new Float32Array(V.length);
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const ux = out[b] - out[a], uy = out[b + 1] - out[a + 1], uz = out[b + 2] - out[a + 2];
    const vx = out[c] - out[a], vy = out[c + 1] - out[a + 1], vz = out[c + 2] - out[a + 2];
    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
    for (const q of [a, b, c]) { N[q] += fx; N[q + 1] += fy; N[q + 2] += fz; }
  }
  const old = mesh.normals;
  for (let i = 0; i < n; i++) {
    let nx = N[i * 3], ny = N[i * 3 + 1], nz = N[i * 3 + 2];
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-12) { nx = old[i * 3]; ny = old[i * 3 + 1]; nz = old[i * 3 + 2]; } else { nx /= l; ny /= l; nz /= l; }
    N[i * 3] = nx; N[i * 3 + 1] = ny; N[i * 3 + 2] = nz;
  }
  console.error(`[flatten] ${moved} shard vertices snapped of ${n}`);
  return { ...mesh, vertices: out, normals: N };
}

/**
 * Line every photo's depth up with the room the keyframes build (point-to-plane ICP, rigid). Shape photos only got a
 * depth scale from their nearest keyframes, so their copy of a surface could sit a few cm off the keyframes' copy:
 * the TSDF then keeps both, and the second shows as flecks and torn sheets on cabinets and shelves.
 * Moves each photo's points and its pose (meta) together so texturing projects through the same corrected camera.
 */
const ICP_MAX_DIST = 0.08;
const ICP_HUBER = 0.015;
const ICP_MAX_SHIFT = 0.08;
const ICP_MAX_ROT = (3 * Math.PI) / 180;
function solve6(A, b) {
  // Gaussian elimination with partial pivoting on a 6x6 system
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < 6; c++) {
    let piv = c;
    for (let r = c + 1; r < 6; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-12) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < 6; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k < 7; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[6] / row[i]);
}
function rotationFromVector(wx, wy, wz) {
  const th = Math.hypot(wx, wy, wz);
  if (th < 1e-12) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const kx = wx / th, ky = wy / th, kz = wz / th, c = Math.cos(th), s = Math.sin(th), v = 1 - c;
  // row-major
  return [
    c + kx * kx * v, kx * ky * v - kz * s, kx * kz * v + ky * s,
    ky * kx * v + kz * s, c + ky * ky * v, ky * kz * v - kx * s,
    kz * kx * v - ky * s, kz * ky * v + kx * s, c + kz * kz * v,
  ];
}
function applyRigidToInput(input, R, c, t) {
  const tf = (arr, isNormal) => {
    if (!arr) return;
    for (let i = 0; i + 2 < arr.length; i += 3) {
      const x = isNormal ? arr[i] : arr[i] - c[0], y = isNormal ? arr[i + 1] : arr[i + 1] - c[1], z = isNormal ? arr[i + 2] : arr[i + 2] - c[2];
      if (!Number.isFinite(x + y + z)) continue;
      const nx = R[0] * x + R[1] * y + R[2] * z, ny = R[3] * x + R[4] * y + R[5] * z, nz = R[6] * x + R[7] * y + R[8] * z;
      if (isNormal) { arr[i] = nx; arr[i + 1] = ny; arr[i + 2] = nz; } else { arr[i] = nx + c[0] + t[0]; arr[i + 1] = ny + c[1] + t[1]; arr[i + 2] = nz + c[2] + t[2]; }
    }
  };
  tf(input.points, false);
  if (input.kf.worldPoints && input.kf.worldPoints !== input.points) tf(input.kf.worldPoints, false);
  if (input.kf.worldNormals) tf(input.kf.worldNormals, true);
  const m = input.kf.meta;
  // camera-to-world M (column-major) becomes A*M, A(x) = R(x - c) + c + t
  const M = m.cameraTransform;
  const out = M.slice();
  for (let col = 0; col < 4; col++) {
    const x = M[col * 4], y = M[col * 4 + 1], z = M[col * 4 + 2];
    const w = M[col * 4 + 3];
    const ox = col === 3 ? x - c[0] : x, oy = col === 3 ? y - c[1] : y, oz = col === 3 ? z - c[2] : z;
    out[col * 4] = R[0] * ox + R[1] * oy + R[2] * oz + (col === 3 ? c[0] + t[0] : 0);
    out[col * 4 + 1] = R[3] * ox + R[4] * oy + R[5] * oz + (col === 3 ? c[1] + t[1] : 0);
    out[col * 4 + 2] = R[6] * ox + R[7] * oy + R[8] * oz + (col === 3 ? c[2] + t[2] : 0);
    out[col * 4 + 3] = w;
  }
  const inv = out.slice();
  // rigid inverse: R^T, -R^T p
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) inv[j * 4 + i] = out[i * 4 + j];
  for (let i = 0; i < 3; i++) inv[12 + i] = -(inv[i] * out[12] + inv[4 + i] * out[13] + inv[8 + i] * out[14]);
  inv[3] = 0; inv[7] = 0; inv[11] = 0; inv[15] = 1;
  m.cameraTransform = Array.isArray(M) ? Array.from(out) : out;
  m.invCameraTransform = Array.isArray(M) ? Array.from(inv) : inv;
  m.cameraPos = [out[12], out[13], out[14]];
  const f = m.cameraFwd;
  m.cameraFwd = [R[0] * f[0] + R[1] * f[1] + R[2] * f[2], R[3] * f[0] + R[4] * f[1] + R[5] * f[2], R[6] * f[0] + R[7] * f[1] + R[8] * f[2]];
}
function alignInputsToMesh(inputs, ref, label) {
  const V = ref.vertices, N = ref.normals;
  const cell = ICP_MAX_DIST;
  const grid = new Map();
  for (let i = 0; i < V.length / 3; i++) {
    const k = `${Math.floor(V[i * 3] / cell)},${Math.floor(V[i * 3 + 1] / cell)},${Math.floor(V[i * 3 + 2] / cell)}`;
    let l = grid.get(k);
    if (!l) grid.set(k, (l = []));
    l.push(i);
  }
  const nearest = (x, y, z) => {
    const gx = Math.floor(x / cell), gy = Math.floor(y / cell), gz = Math.floor(z / cell);
    let best = -1, bd = ICP_MAX_DIST * ICP_MAX_DIST;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const l = grid.get(`${gx + dx},${gy + dy},${gz + dz}`);
      if (!l) continue;
      for (const j of l) {
        const ex = V[j * 3] - x, ey = V[j * 3 + 1] - y, ez = V[j * 3 + 2] - z;
        const d = ex * ex + ey * ey + ez * ez;
        if (d < bd) { bd = d; best = j; }
      }
    }
    return best;
  };
  let moved = 0, skipped = 0, before = 0, after = 0, counted = 0;
  for (const input of inputs) {
    const P = input.points;
    const count = P.length / 3;
    const step = Math.max(1, Math.floor(count / 3000));
    const c = input.kf.meta.cameraPos.slice();
    let R = [1, 0, 0, 0, 1, 0, 0, 0, 1], t = [0, 0, 0];
    let firstRes = null, lastRes = null, ok = true;
    for (let it = 0; it < 8; it++) {
      const A = Array.from({ length: 6 }, () => new Array(6).fill(0));
      const b = new Array(6).fill(0);
      let sum = 0, n = 0;
      for (let i = 0; i < count; i += step) {
        const x0 = P[i * 3] - c[0], y0 = P[i * 3 + 1] - c[1], z0 = P[i * 3 + 2] - c[2];
        if (!Number.isFinite(x0 + y0 + z0)) continue;
        const px = R[0] * x0 + R[1] * y0 + R[2] * z0 + c[0] + t[0];
        const py = R[3] * x0 + R[4] * y0 + R[5] * z0 + c[1] + t[1];
        const pz = R[6] * x0 + R[7] * y0 + R[8] * z0 + c[2] + t[2];
        const j = nearest(px, py, pz);
        if (j < 0) continue;
        const nx = N[j * 3], ny = N[j * 3 + 1], nz = N[j * 3 + 2];
        const r = nx * (px - V[j * 3]) + ny * (py - V[j * 3 + 1]) + nz * (pz - V[j * 3 + 2]);
        const w = Math.abs(r) <= ICP_HUBER ? 1 : ICP_HUBER / Math.abs(r);
        // d r / d(omega) = (p - c) x n, d r / d t = n (rotation about the camera)
        const qx = px - c[0], qy = py - c[1], qz = pz - c[2];
        const J = [qy * nz - qz * ny, qz * nx - qx * nz, qx * ny - qy * nx, nx, ny, nz];
        for (let a = 0; a < 6; a++) {
          b[a] -= w * J[a] * r;
          for (let bb = 0; bb < 6; bb++) A[a][bb] += w * J[a] * J[bb];
        }
        sum += Math.abs(r); n++;
      }
      if (n < 200) { ok = false; break; }
      const res = sum / n;
      if (firstRes === null) firstRes = res;
      lastRes = res;
      for (let a = 0; a < 6; a++) A[a][a] += 1e-3 * n;
      const x = solve6(A, b);
      if (!x) { ok = false; break; }
      const dR = rotationFromVector(x[0], x[1], x[2]);
      const nR = new Array(9);
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) nR[i * 3 + j] = dR[i * 3] * R[j] + dR[i * 3 + 1] * R[3 + j] + dR[i * 3 + 2] * R[6 + j];
      R = nR;
      t = [dR[0] * t[0] + dR[1] * t[1] + dR[2] * t[2] + x[3], dR[3] * t[0] + dR[4] * t[1] + dR[5] * t[2] + x[4], dR[6] * t[0] + dR[7] * t[1] + dR[8] * t[2] + x[5]];
      if (Math.hypot(x[0], x[1], x[2]) < 1e-5 && Math.hypot(x[3], x[4], x[5]) < 1e-4) break;
    }
    const angle = Math.acos(Math.max(-1, Math.min(1, (R[0] + R[4] + R[8] - 1) / 2)));
    if (!ok || Math.hypot(...t) > ICP_MAX_SHIFT || angle > ICP_MAX_ROT || lastRes >= firstRes) { skipped++; continue; }
    applyRigidToInput(input, R, c, t);
    moved++;
    before += firstRes; after += lastRes; counted++;
  }
  console.error(`[align ${label}] ${moved} moved, ${skipped} kept; mean surface gap ${(1000 * before / Math.max(1, counted)).toFixed(1)} -> ${(1000 * after / Math.max(1, counted)).toFixed(1)} mm`);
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
        const gkf = geometryKeyframe(g, rgb);
        gkf.textureFile = `geo_${gi}.jpg`;
        gkf.rawGeoIndex = gi;
        return gkf;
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
    let floorY = Number(header.floorY) || 0;
    let ceilingHeight = Number(header.ceilingHeight) || 2.6;
    const phoneCeiling = ceilingHeight;
    const minX = Number(header.minX) || 0;
    const minZ = Number(header.minZ) || 0;
    const walls = buildWallSegments(polygon);
    const maxWallY = floorY + ceilingHeight + 0.15;

    // time of each phase, in the stats (the worker reports them)
    const phases = {};
    let tPhase = Date.now();
    const mark = name => { const now = Date.now(); phases[name] = now - tPhase; tPhase = now; };
    mark('load');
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
    if (process.env.SCANSPACE_ICP === '1') {
      const ref = reconstructTSDF(dropPointsAboveCeiling(alignedInputs, floorY, ceilingHeight), polygon, floorY, ceilingHeight);
      if (ref) {
        alignInputsToMesh(geoInputs, ref, 'shape photos');
        if (process.env.SCANSPACE_ICP_KF === '1') alignInputsToMesh(alignedInputs, ref, 'keyframes');
      }
    }
    mark('align');
    const tsdfInputs = geoInputs.length ? alignedInputs.concat(geoInputs) : alignedInputs;
    const fuse = () => reconstructTSDF(
      dropPointsAboveCeiling(tsdfInputs, floorY, ceilingHeight),
      polygon,
      floorY,
      ceilingHeight,
      { fineDetail: true }
    );
    let fusedMesh = fuse();
    if (!fusedMesh) {
      throw new Error('DA3 TSDF reconstruction returned null');
    }
    // The phone's floor is off: the mesh once more, round the floor as it is (it evens and closes the floor by its height)
    const floorLift = floorLiftOf(fusedMesh, floorY);
    if (floorLift) {
      floorY += floorLift;
      ceilingHeight -= floorLift;
      ceilingHeight = fitRoomToMesh(fusedMesh, polygon, floorY, ceilingHeight, alignedInputs)?.ceilingHeight ?? ceilingHeight;
      console.error(`[floor] corrected, ceiling ${ceilingHeight.toFixed(2)} m: the mesh made again`);
      fusedMesh = fuse() || fusedMesh;
    }
    mark('tsdf');
    if (process.env.SCANSPACE_FLATTEN === '1') fusedMesh = flattenFlatFaces(fusedMesh);
    if (process.env.SCANSPACE_POISSON_CMD && args['core-dir']) {
      try {
        fusedMesh = await rebuildPiecesSmooth(fusedMesh, {
          polygon, floorY, ceilingHeight, minX, minZ, coreDir: args['core-dir'], cmd: process.env.SCANSPACE_POISSON_CMD,
        });
      } catch (err) {
        console.error(`[poisson] skipped: ${err instanceof Error ? err.message : err}`);
      }
    }

    mark('poisson');
    // Shape photos with a colour grid can also texture, at a lower weight (only those, so the app has their JPEGs)
    const geoTextureInputs = GEO_TEXTURE_WEIGHT > 0
      ? geoInputs
        .filter(gi => gi.kf.rgbGrid && gi.kf.meta.texWidth > 0)
        .map(gi => ({ kf: gi.kf, depths: gi.depths, points: gi.points, validMask: gi.validMask, textureWeight: GEO_TEXTURE_WEIGHT }))
      : [];
    const textureInputs = geoTextureInputs.length ? alignedInputs.concat(geoTextureInputs) : alignedInputs;
    const out = buildTexturedSCM1V2(fusedMesh, textureInputs, walls, floorY, ceilingHeight, minX, minZ);
    mark('texture');
    // A chunk textured by a shape photo names it in raw_geo.scraw (rawGeoIndex) instead of raw_scan.scraw
    let geoTexturedTris = 0;
    for (const chunk of out.manifest.keyframes || []) {
      const k = chunk.rawKfIndex;
      if (Number.isInteger(k) && k >= alignedInputs.length) {
        chunk.rawGeoIndex = textureInputs[k].kf.rawGeoIndex;
        chunk.rawKfIndex = -1;
        geoTexturedTris += Math.round((chunk.indexCount || 0) / 3);
      }
    }
    // The room as the mesh shows it (walls and ceiling), in the app's room coordinates (minus minX/minZ)
    let roomFit = null;
    try {
      const fit = fitRoomToMesh(fusedMesh, polygon, floorY, ceilingHeight, alignedInputs, phoneCeiling);
      if (fit) {
        const local = pts => pts.map(p => ({ x: Math.round((p[0] - minX) * 1000) / 1000, z: Math.round((p[1] - minZ) * 1000) / 1000 }));
        roomFit = { ...fit, floorPolygon: local(fit.polygon), fromFloorPolygon: local(fit.fromPolygon) };
        delete roomFit.polygon;
        delete roomFit.fromPolygon;
      }
    } catch (err) {
      console.error(`[room fit] skipped: ${err instanceof Error ? err.message : err}`);
    }
    mark('roomFit');
    const finalManifest = {
      ...out.manifest,
      ...(roomFit ? { roomFit } : {}),
      // (what reads the capture beside this mesh adds it to the capture's floorY)
      ...(floorLift ? { floorLift } : {}),
      cloudEnhanced: true,
      cloudModel: metaJson.model || 'DA3NESTED-GIANT-LARGE-1.1',
      stats: {
        ...out.stats,
        geometryPhotos: geoInputs.length,
        geoTexturedTris,
        meshBinBytes: out.binBuf.byteLength,
        elapsedMs: Date.now() - t0,
        phases,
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
