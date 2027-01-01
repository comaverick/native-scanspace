const EPS = 1e-6;

export function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function validateNumber(value, min, max, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${label} must be between ${min} and ${max}.`);
  }
  return value;
}

function sanitizeText(value, max = 100) {
  return Array.from(String(value || '')).filter(c => c.charCodeAt(0) >= 32 && c !== '<' && c !== '>').join('').trim().slice(0, max);
}

function assetUrl(value) {
  if (!value) return '';
  if (typeof value !== 'string' || value.length > 2048 || !/^(https:\/\/[^\s]+|\/(?!\/)[^\s\\]*)$/.test(value)) {
    return '';
  }
  return value;
}

function sanitizeLocalUri(value) {
  if (typeof value !== 'string' || value.length > 2048) return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('<') || trimmed.includes('>')) return '';
  return /^(file:\/\/\/[^\r\n]+|\/(?!\/)[^\r\n]*)$/.test(trimmed) ? trimmed : '';
}

function sanitizeDebugRecording(raw) {
  const uri = sanitizeLocalUri(raw?.uri);
  if (!uri) return null;
  return {
    uri,
    bytes: Math.max(0, Math.round(Number(raw.bytes) || 0)),
    durationSec: Math.max(0, Number(raw.durationSec) || 0),
    startT: Math.max(0, Number(raw.startT) || 0)
  };
}

/** The room outline and ceiling the cloud cut the pieces in: the phone cuts in the same, or pieces get other ids. */
function sanitizePieceCut(raw) {
  const ceilingHeight = Number(raw?.ceilingHeight);
  const pts = Array.isArray(raw?.floorPolygon) ? raw.floorPolygon.map(p => ({ x: Number(p?.x), z: Number(p?.z) })) : [];
  if (!(ceilingHeight > 1 && ceilingHeight < 20) || pts.length < 3 || pts.length > 32) return null;
  return pts.every(p => Math.abs(p.x) < 100 && Math.abs(p.z) < 100) ? { floorPolygon: pts, ceilingHeight } : null;
}

export function sanitizeWallOpenings(list) {
  const spot = p => (Array.isArray(p) && p.length === 2 && p.every(v => Number.isFinite(v) && Math.abs(v) < 100) ? [p[0], p[1]] : null);
  return list.slice(0, 60)
    .map(o => ({ kind: sanitizeText(o?.kind, 20), a: spot(o?.a), b: spot(o?.b), low: Number(o?.low), high: Number(o?.high) }))
    .filter(o => o.a && o.b && o.low >= 0 && o.high > o.low && o.high < 20);
}

function sanitizeScanMesh(raw) {
  if (!raw || typeof raw !== 'object' || (raw.version !== 1 && raw.version !== 2)) return null;
  const meshUri = sanitizeLocalUri(raw.meshUri);
  if (!meshUri || !Array.isArray(raw.keyframes) || raw.keyframes.length === 0) return null;
  // (the cloud mesh has one entry per photo it took colour from, ~300: a lower limit here drops parts of the room)
  const keyframes = raw.keyframes.slice(0, 1000).map((kf, idx) => {
    if (!kf || typeof kf !== 'object') return null;
    const textureUri = sanitizeLocalUri(kf.textureUri);
    if (!textureUri) return null;
    const width = Math.round(Number(kf.width));
    const height = Math.round(Number(kf.height));
    const vertexOffset = Math.round(Number(kf.vertexOffset));
    const vertexCount = Math.round(Number(kf.vertexCount));
    const indexOffset = Math.round(Number(kf.indexOffset));
    const indexCount = Math.round(Number(kf.indexCount));
    if (
      !Number.isFinite(width) || width < 16 || width > 4096 ||
      !Number.isFinite(height) || height < 16 || height > 4096 ||
      !Number.isFinite(vertexOffset) || vertexOffset < 0 ||
      !Number.isFinite(vertexCount) || vertexCount < 3 || vertexCount > 65535 ||
      !Number.isFinite(indexOffset) || indexOffset < 0 ||
      !Number.isFinite(indexCount) || indexCount < 3
    ) {
      return null;
    }
    const rawGain = Array.isArray(kf.colorGain) && kf.colorGain.length === 3 ? kf.colorGain : null;
    const colorGain = rawGain && rawGain.every(g => typeof g === 'number' && Number.isFinite(g))
      ? rawGain.map(g => Math.max(0.45, Math.min(2.10, Math.round(g * 1000) / 1000)))
      : [1, 1, 1];
    return {
      id: sanitizeText(kf.id || `kf-${idx}`, 40),
      textureUri,
      width,
      height,
      vertexOffset,
      vertexCount,
      indexOffset,
      indexCount,
      colorGain
    };
  }).filter(Boolean);
  if (keyframes.length === 0) return null;
  const wallBaseColors = Array.isArray(raw.wallBaseColors)
    ? raw.wallBaseColors.slice(0, 32).map(c => (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c.toLowerCase() : '#e2ddd5'))
    : [];
  const triangleCount = Math.max(0, Math.round(Number(raw.triangleCount) || 0));
  const vertexCount = Math.max(0, Math.round(Number(raw.vertexCount) || 0));
  const rawCaptureUri = sanitizeLocalUri(raw.rawCaptureUri);
  const rawCaptureBytes = Math.max(0, Math.round(Number(raw.rawCaptureBytes) || 0));
  const rawKeyframeCount = Math.max(0, Math.round(Number(raw.rawKeyframeCount) || 0));
  // Extra photos for the cloud's shape step (raw_geo.scraw), beside the raw capture
  const rawGeoUri = sanitizeLocalUri(raw.rawGeoUri);
  return {
    version: raw.version,
    meshUri,
    triangleCount,
    vertexCount,
    wallBaseColors,
    keyframes,
    ...(raw.cloudEnhanced === true ? {
      cloudEnhanced: true,
      cloudModel: sanitizeText(raw.cloudModel, 80),
      ...(typeof raw.cloudScanId === 'string' && /^[0-9a-f-]{36}$/i.test(raw.cloudScanId) ? { cloudScanId: raw.cloudScanId } : {}),
      ...(sanitizeLocalUri(raw.photoLabelsUri) ? { photoLabelsUri: sanitizeLocalUri(raw.photoLabelsUri) } : {}),
      // The cloud's second stage: the mesh the pieces were cut from (before colours were evened), the patches and the
      // simplified pieces
      ...(sanitizeLocalUri(raw.segmentMeshUri) ? { segmentMeshUri: sanitizeLocalUri(raw.segmentMeshUri) } : {}),
      ...(sanitizeLocalUri(raw.holePatchesUri) ? { holePatchesUri: sanitizeLocalUri(raw.holePatchesUri) } : {}),
      // the ceiling and walls as clean flat pictures, and when they were made
      ...(sanitizeLocalUri(raw.flatSheetsUri) ? { flatSheetsUri: sanitizeLocalUri(raw.flatSheetsUri), flatStamp: Math.max(0, Math.round(Number(raw.flatStamp) || 0)) } : {}),
      // the cloud's own piece list (regroup.json): with it the pieces stand as their solid models
      ...(sanitizeLocalUri(raw.regroupUri) ? { regroupUri: sanitizeLocalUri(raw.regroupUri) } : {}),
      // when the cloud made the second stage; piecesStamp: set when a newer one replaced it, the pieces are cut again
      ...(Number(raw.stage2Stamp) > 0 ? { stage2Stamp: Math.round(Number(raw.stage2Stamp)) } : {}),
      ...(Number(raw.piecesStamp) > 0 ? { piecesStamp: Math.round(Number(raw.piecesStamp)) } : {}),
      ...(sanitizePieceCut(raw.pieceCut) ? { pieceCut: sanitizePieceCut(raw.pieceCut) } : {}),
      // the crisp furniture for Walk (crisp.bin), and when it was made
      ...(sanitizeLocalUri(raw.crispUri) ? { crispUri: sanitizeLocalUri(raw.crispUri), crispStamp: Math.max(0, Math.round(Number(raw.crispStamp) || 0)) } : {}),
      // (the cloud is still making it: looked for while the room is open)
      ...(raw.crispAwaited === true ? { crispAwaited: true } : {}),
      // the doors, windows and curtains the cloud knew in the photos: they stay as they are when a wall is painted
      ...(Array.isArray(raw.wallOpenings) ? { wallOpenings: sanitizeWallOpenings(raw.wallOpenings) } : {}),
      ...(Array.isArray(raw.rebuiltPieces) ? {
        rebuiltPieces: raw.rebuiltPieces.slice(0, 200)
          .map(e => ({ id: sanitizeText(e?.id, 80), uri: sanitizeLocalUri(e?.uri) }))
          .filter(e => e.id && e.uri)
      } : {})
    } : {}),
    ...(rawCaptureUri ? {
      rawCaptureUri,
      rawCaptureBytes,
      rawKeyframeCount,
      ...(rawGeoUri ? {
        rawGeoUri,
        rawGeoBytes: Math.max(0, Math.round(Number(raw.rawGeoBytes) || 0)),
        rawGeoCount: Math.max(0, Math.min(1000, Math.round(Number(raw.rawGeoCount) || 0)))
      } : {})
    } : {})
  };
}

export function material(value = {}) {
  const color = value.color || '#e6e1d8';
  if (!/^#[0-9a-f]{6}$/i.test(color)) throw new Error('Invalid surface color.');
  const kind = value.kind && ['paint', 'tile', 'wood', 'vinyl'].includes(value.kind) ? value.kind : 'paint';
  const paintFinish = value.paintFinish && ['Matte', 'Eggshell', 'Satin'].includes(value.paintFinish)
    ? value.paintFinish
    : 'Matte';
  return {
    color,
    kind,
    paintFinish,
    productId: sanitizeText(value.productId, 80),
    textureUrl: assetUrl(value.textureUrl),
    tileSize: validateNumber(value.tileSize ?? 0.6, 0.05, 5, 'Texture size'),
    rotation: validateNumber(value.rotation ?? 0, -360, 360, 'Texture rotation'),
    coats: validateNumber(value.coats ?? 2, 1, 6, 'Coats'),
    waste: validateNumber(value.waste ?? 0.1, 0, 0.5, 'Allowance')
  };
}

export function signedArea(p) {
  return p.reduce((s, a, i) => {
    const b = p[(i + 1) % p.length];
    return s + a.x * b.z - b.x * a.z;
  }, 0) / 2;
}

export function area(p) {
  return Math.abs(signedArea(p));
}

export function distance(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function cross(a, b, c) {
  return (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
}

function onSegment(p, a, b) {
  return Math.abs(cross(a, b, p)) < EPS && p.x >= Math.min(a.x, b.x) - EPS && p.x <= Math.max(a.x, b.x) + EPS && p.z >= Math.min(a.z, b.z) - EPS && p.z <= Math.max(a.z, b.z) + EPS;
}

function intersects(a, b, c, d) {
  return cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0 || onSegment(c, a, b) || onSegment(d, a, b) || onSegment(a, c, d) || onSegment(b, c, d);
}

export function inside(p, polygon) {
  let result = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    if (onSegment(p, a, b)) return true;
    const aIsPast = a.z > p.z;
    const bIsPast = b.z > p.z;
    if (aIsPast !== bIsPast && p.x < (b.x - a.x) * (p.z - a.z) / (b.z - a.z) + a.x) {
      result = !result;
    }
  }
  return result;
}

export function segmentDistance(p, a, b) {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < EPS) return distance(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / lenSq));
  return distance(p, {
    x: a.x + t * dx,
    z: a.z + t * dz
  });
}

export function footprint(item) {
  const {
    width,
    depth
  } = item.dimensions;
  const c = Math.cos(item.rotation);
  const s = Math.sin(item.rotation);
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, z]) => ({
    x: item.position.x + x * width / 2 * c + z * depth / 2 * s,
    z: item.position.z - x * width / 2 * s + z * depth / 2 * c
  }));
}

export function placementValid(item, polygon) {
  const f = footprint(item);
  return f.every(p => inside(p, polygon)) && f.every((p, i) => {
    const b = f[(i + 1) % 4];
    return polygon.every((a, j) => {
      const d = polygon[(j + 1) % polygon.length];
      return !(cross(p, b, a) * cross(p, b, d) < -EPS && cross(a, d, p) * cross(a, d, b) < -EPS);
    });
  });
}

/**
 * Furniture cut out of the scan may already reach into a wall (its box is larger than the piece): where it was scanned
 * it always fits, else it would vanish from the room. Moved, it needs its middle inside and its corners no more than
 * 50 cm outside.
 */
export function scannedPlacementValid(item, polygon) {
  const near = (p, m) => inside(p, polygon) || polygon.some((a, i) => segmentDistance(p, a, polygon[(i + 1) % polygon.length]) <= m);
  const o = item.scanOrigin;
  if (o && distance(item.position, o) < 0.01 && near(item.position, 0.5)) return true;
  return inside(item.position, polygon) && footprint(item).every(p => near(p, 0.5));
}

export function walkable(p, room, radius = 0.18) {
  if (!inside(p, room.floorPolygon) || room.walls.some(w => segmentDistance(p, w.start, w.end) < radius)) {
    return false;
  }
  return !room.placedProducts.some(item => {
    const f = footprint(item);
    return item.position.y < 1.7 && item.position.y + item.dimensions.height > 0.15 && (inside(p, f) || f.some((a, i) => segmentDistance(p, a, f[(i + 1) % 4]) < radius));
  });
}

export function roomCenter(room) {
  const p = room.floorPolygon;
  const center = {
    x: p.reduce((s, v) => s + v.x, 0) / p.length,
    z: p.reduce((s, v) => s + v.z, 0) / p.length
  };
  if (walkable(center, room)) return center;
  const xs = p.map(v => v.x);
  const zs = p.map(v => v.z);
  let best = center;
  let bestDistance = Infinity;
  const step = Math.max(0.2, Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs)) / 60);
  for (let x = Math.min(...xs) + 0.25; x < Math.max(...xs); x += step) {
    for (let z = Math.min(...zs) + 0.25; z < Math.max(...zs); z += step) {
      const d = distance({
        x,
        z
      }, center);
      if (d < bestDistance && walkable({
        x,
        z
      }, room, 0.25)) {
        best = {
          x,
          z
        };
        bestDistance = d;
      }
    }
  }
  return best;
}

export function normalizeRoom(input) {
  if (!input || typeof input !== 'object') {
    throw new Error('A room is required.');
  }
  if (!Array.isArray(input.floorPolygon) || input.floorPolygon.length < 3 || input.floorPolygon.length > 32) {
    throw new Error('A room needs 3 to 32 corners.');
  }
  const polygon = input.floorPolygon.map(p => ({
    x: validateNumber(p.x, -50, 50, 'Corner X'),
    z: validateNumber(p.z, -50, 50, 'Corner Z')
  }));
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    if (distance(a, b) < 0.2) {
      throw new Error('Walls must be at least 20 cm long.');
    }
    for (let j = i + 1; j < polygon.length; j++) {
      if (j !== i + 1 && !(i === 0 && j === polygon.length - 1) && intersects(a, b, polygon[j], polygon[(j + 1) % polygon.length])) {
        throw new Error('Room edges overlap or cross.');
      }
    }
  }
  validateNumber(area(polygon), 1, 2500, 'Floor area');
  const height = validateNumber(input.ceilingHeight ?? 2.7, 1.8, 8, 'Ceiling height');
  const walls = polygon.map((start, i) => {
    const end = polygon[(i + 1) % polygon.length];
    const length = distance(start, end);
    const src = input.walls?.[i] || {};
    if (src.openings && (!Array.isArray(src.openings) || src.openings.length > 16)) {
      throw new Error('Too many wall openings.');
    }
    const openings = (src.openings || []).map((o, k) => ({
      id: sanitizeText(o.id || `opening-${k}`, 80),
      type: o.type === 'door' ? 'door' : 'window',
      offset: validateNumber(o.offset, 0, length, 'Opening offset'),
      bottom: validateNumber(o.bottom, 0, height, 'Opening bottom'),
      width: validateNumber(o.width, 0.1, length, 'Opening width'),
      height: validateNumber(o.height, 0.1, height, 'Opening height')
    }));
    openings.forEach((o, k) => {
      if (o.offset + o.width > length + EPS || o.bottom + o.height > height + EPS) {
        throw new Error('Opening extends beyond its wall.');
      }
      if (openings.slice(k + 1).some(b => o.offset < b.offset + b.width - EPS && o.offset + o.width > b.offset + EPS && o.bottom < b.bottom + b.height - EPS && o.bottom + o.height > b.bottom + EPS)) {
        throw new Error('Wall openings overlap.');
      }
    });
    return {
      id: `wall-${i}`,
      start,
      end,
      height,
      inferred: src.inferred === true,
      openings,
      material: material(src.material),
      // (its look as it was scanned, once a new one was chosen: what has it is painted, whatever the colour)
      ...(src.scannedMaterial ? { scannedMaterial: material(src.scannedMaterial) } : {})
    };
  });
  if (input.placedProducts && (!Array.isArray(input.placedProducts) || input.placedProducts.length > 80)) {
    throw new Error('A room supports at most 80 objects.');
  }
  const objectOf = (o, i) => {
    const d = o.dimensions || {};
    const p = o.position || {};
    const isScanned = o.kind === 'scanned';
    const item = {
      id: sanitizeText(o.id || `object-${i}`, 80),
      productId: sanitizeText(o.productId, 80),
      name: sanitizeText(o.name || 'Object'),
      modelUrl: assetUrl(o.modelUrl),
      color: material({
        color: o.color || '#ad8563'
      }).color,
      position: {
        x: validateNumber(p.x, -50, 50, 'Object X'),
        y: validateNumber(p.y ?? 0, 0, height, 'Object Y'),
        z: validateNumber(p.z, -50, 50, 'Object Z')
      },
      rotation: validateNumber(o.rotation ?? 0, -Math.PI * 20, Math.PI * 20, 'Object rotation'),
      dimensions: {
        width: validateNumber(d.width, 0.05, 20, 'Object width'),
        height: validateNumber(d.height, 0.05, 8, 'Object height'),
        depth: validateNumber(d.depth, 0.05, 20, 'Object depth')
      }
    };
    if (isScanned) {
      // A piece of the scanned mesh: scanOrigin is where it stood in the scan
      const origin = o.scanOrigin || {};
      item.kind = 'scanned';
      item.scanSourceId = sanitizeText(o.scanSourceId || item.id, 80);
      item.scanOrigin = {
        x: validateNumber(origin.x, -50, 50, 'Scanned object X'),
        z: validateNumber(origin.z, -50, 50, 'Scanned object Z'),
        rotation: validateNumber(origin.rotation ?? 0, -Math.PI * 20, Math.PI * 20, 'Scanned object rotation')
      };
    }
    return item;
  };
  const placedProducts = (input.placedProducts || []).map((o, i) => {
    const item = objectOf(o, i);
    const fits = item.kind === 'scanned' ? scannedPlacementValid(item, polygon) : placementValid(item, polygon);
    if (!fits || item.position.y + item.dimensions.height > height + EPS) {
      throw new Error('An object is outside the room.');
    }
    return item;
  });
  // Furniture put away in storage: out of the room (its spot is filled like a moved piece's) until placed again.
  // Kept as it was; one that no longer reads right is dropped rather than failing the room.
  const storedProducts = (Array.isArray(input.storedProducts) ? input.storedProducts.slice(0, 80) : []).flatMap((o, i) => {
    try {
      return [objectOf(o, placedProducts.length + i)];
    } catch {
      return [];
    }
  });
  if (new Set([...placedProducts, ...storedProducts].map(o => o.id)).size !== placedProducts.length + storedProducts.length) {
    throw new Error('Object IDs must be unique.');
  }
  const sm = input.scanMetadata || {};
  const debugRecording = sanitizeDebugRecording(sm.debugRecording);
  const validModes = ['iphone-ar', 'lidar', 'depth', 'assisted', 'manual', 'sample'];
  const capturedMesh = Array.isArray(input.capturedMesh)
    ? input.capturedMesh.slice(0, 1500).filter(entry =>
        Array.isArray(entry) &&
        entry.length === 9 &&
        entry.every(v => typeof v === 'number' && Number.isFinite(v)) &&
        Math.abs(entry[0]) <= 60 &&
        entry[1] >= -5 &&
        entry[1] <= 15 &&
        Math.abs(entry[2]) <= 60
      ).map(entry => [
        entry[0],
        entry[1],
        entry[2],
        entry[3],
        entry[4],
        entry[5],
        Math.max(0, Math.min(1, entry[6])),
        Math.max(0, Math.min(1, entry[7])),
        Math.max(0, Math.min(1, entry[8]))
      ])
    : [];
  return {
    version: 1,
    name: sanitizeText(input.name) || 'My room',
    unit: 'meters',
    floorPolygon: polygon,
    ceilingHeight: height,
    walls,
    floorMaterial: material(input.floorMaterial),
    ...(input.scannedFloorMaterial ? { scannedFloorMaterial: material(input.scannedFloorMaterial) } : {}),
    ceilingMaterial: material(input.ceilingMaterial),
    placedProducts,
    storedProducts,
    scannedObjectsSource: sanitizeLocalUri(input.scannedObjectsSource),
    scannedObjectsCount: Math.max(0, Math.min(200, Math.round(Number(input.scannedObjectsCount) || 0))),
    capturedMesh,
    scanMesh: sanitizeScanMesh(input.scanMesh),
    scanMetadata: {
      mode: sm.mode && validModes.includes(sm.mode) ? sm.mode : 'manual',
      depthSupported: sm.depthSupported === true,
      capturedColorSupported: sm.capturedColorSupported === true,
      depthFrames: validateNumber(sm.depthFrames ?? 0, 0, 1e7, 'Frame count'),
      pointCount: validateNumber(sm.pointCount ?? 0, 0, 1e6, 'Point count'),
      confidence: validateNumber(sm.confidence ?? 0, 0, 1, 'Scan quality'),
      partial: sm.partial === true,
      coverage: validateNumber(sm.coverage ?? 0, 0, 100, 'Scan coverage'),
      inferredWallCount: validateNumber(sm.inferredWallCount ?? 0, 0, 32, 'Inferred wall count'),
      deviceInfo: sanitizeText(sm.deviceInfo, 250),
      ...(sm.appBuild ? {
        appBuild: {
          version: sanitizeText(sm.appBuild.version, 20),
          buildNumber: sanitizeText(sm.appBuild.buildNumber, 20),
          commit: sanitizeText(sm.appBuild.commit, 40)
        }
      } : {}),
      captureAudit:
        sm.captureAudit && typeof sm.captureAudit === 'object' && !Array.isArray(sm.captureAudit)
          ? sm.captureAudit
          : null,
      ...(debugRecording ? { debugRecording } : {})
    }
  };
}

export function rectangle(width = 4, length = 5, height = 2.7) {
  return normalizeRoom({
    name: 'My room',
    floorPolygon: [{
      x: 0,
      z: 0
    }, {
      x: width,
      z: 0
    }, {
      x: width,
      z: length
    }, {
      x: 0,
      z: length
    }],
    ceilingHeight: height,
    floorMaterial: material({
      kind: 'wood',
      color: '#b99d7a',
      tileSize: 0.22
    }),
    walls: [],
    scanMetadata: {
      mode: 'manual',
      depthSupported: false,
      capturedColorSupported: false,
      depthFrames: 0,
      pointCount: 0,
      confidence: 1,
      partial: false,
      coverage: 100,
      inferredWallCount: 0,
      deviceInfo: 'iPhone Manual'
    }
  });
}

export function lShapedRoom(height = 2.7) {
  return normalizeRoom({
    name: 'L-shaped living area',
    floorPolygon: [{
      x: 0,
      z: 0
    }, {
      x: 5.2,
      z: 0
    }, {
      x: 5.2,
      z: 2.8
    }, {
      x: 2.8,
      z: 2.8
    }, {
      x: 2.8,
      z: 4.8
    }, {
      x: 0,
      z: 4.8
    }],
    ceilingHeight: height,
    floorMaterial: material({
      kind: 'wood',
      color: '#b99d7a',
      tileSize: 0.22
    }),
    walls: [],
    scanMetadata: {
      mode: 'manual',
      depthSupported: false,
      capturedColorSupported: false,
      depthFrames: 0,
      pointCount: 0,
      confidence: 1,
      partial: false,
      coverage: 100,
      inferredWallCount: 0,
      deviceInfo: 'iPhone L-Shape Preset'
    }
  });
}

/** A room with its walls and floor as they were scanned. */
export function asScanned(room) {
  const { scannedFloorMaterial, ...rest } = room;
  return {
    ...rest,
    floorMaterial: scannedFloorMaterial || room.floorMaterial,
    walls: room.walls.map(({ scannedMaterial, ...wall }) => ({ ...wall, material: scannedMaterial || wall.material }))
  };
}

export function surfaceAreas(room) {
  const walls = room.walls.map(w => {
    const gross = distance(w.start, w.end) * w.height;
    const openings = w.openings.reduce((s, o) => s + o.width * o.height, 0);
    return {
      id: w.id,
      gross,
      openings,
      net: Math.max(0, gross - openings)
    };
  });
  return {
    floor: area(room.floorPolygon),
    walls,
    wallNet: walls.reduce((s, w) => s + w.net, 0)
  };
}

// Bounded knapsack in centilitres: minimize cost, then excess volume. Respects branch stock.
export function optimizePackages(liters, variants) {
  const target = Math.ceil(liters * 100 - 1e-7);
  if (target <= 0) return [];
  if (target > 200000 || variants.length > 12 || !variants.length) {
    throw new Error('Paint requirement or package group is too large.');
  }
  const options = variants.map(v => ({
    ...v,
    units: Math.round(validateNumber(v.volume, 0.01, 100, 'Package volume') * 100),
    stock: Math.floor(validateNumber(v.stock, 0, 1e7, 'Available stock')),
    cents: Math.round(validateNumber(v.price, 0, 1e7, 'Price') * 100)
  }));
  const cap = target + Math.max(...options.map(o => o.units));
  const costs = new Float64Array(cap + 1).fill(Infinity);
  const paths = new Array(cap + 1).fill(null);
  costs[0] = 0;
  options.forEach((v, index) => {
    let left = Math.min(v.stock, Math.ceil(cap / v.units));
    let chunk = 1;
    while (left > 0) {
      const qty = Math.min(left, chunk);
      const vol = qty * v.units;
      const cost = qty * v.cents;
      for (let n = cap; n >= vol; n--) {
        if (costs[n - vol] + cost < costs[n]) {
          costs[n] = costs[n - vol] + cost;
          paths[n] = {
            index,
            qty,
            previous: paths[n - vol]
          };
        }
      }
      left -= qty;
      chunk *= 2;
    }
  });
  let best = -1;
  for (let n = target; n <= cap; n++) {
    if (Number.isFinite(costs[n]) && (best < 0 || costs[n] < costs[best])) {
      best = n;
    }
  }
  if (best < 0) throw new Error('Not enough available paint in this branch.');
  const counts = new Map();
  let cursor = paths[best];
  while (cursor) {
    counts.set(cursor.index, (counts.get(cursor.index) || 0) + cursor.qty);
    cursor = cursor.previous;
  }
  return [...counts].map(([i, quantity]) => ({
    productId: String(options[i].id),
    quantity,
    volume: options[i].volume
  }));
}

export function estimateRoom(raw, products, availableFn) {
  const room = normalizeRoom(raw);
  const areas = surfaceAreas(room);
  const map = new Map(products.filter(p => p.isActive !== false && p.scanSpace?.enabled).map(p => [String(p._id), p]));
  const calculations = [];
  const lines = new Map();
  const getProd = id => {
    const p = map.get(id);
    if (!p) {
      throw new Error('A selected product is unavailable or not configured for ScanSpace.');
    }
    return p;
  };
  const addLine = (id, qty) => {
    const p = getProd(id);
    validateNumber(p.sellingPrice, 0, 1e7, 'Product price');
    lines.set(id, {
      productId: id,
      name: p.name,
      sku: p.sku,
      unit: p.unit,
      unitPrice: p.sellingPrice,
      quantity: (lines.get(id)?.quantity || 0) + qty,
      available: availableFn(id)
    });
  };
  const groups = new Map();
  room.walls.forEach((w, i) => {
    if (!w.material.productId) return;
    const key = `${w.material.productId}:${w.material.coats}:${w.material.waste}`;
    const g = groups.get(key) || {
      material: w.material,
      net: 0,
      gross: 0,
      openings: 0
    };
    g.net += areas.walls[i].net;
    g.gross += areas.walls[i].gross;
    g.openings += areas.walls[i].openings;
    groups.set(key, g);
  });
  for (const g of groups.values()) {
    const p = getProd(g.material.productId);
    const m = p.scanSpace;
    if (m.materialType !== 'paint') {
      throw new Error('Wall products must be paint.');
    }
    const coverage = validateNumber(m.coveragePerLiter, 0.1, 50, 'Paint coverage');
    const coats = g.material.coats;
    const waste = g.material.waste;
    const rawLiters = g.net * coats / coverage;
    const required = rawLiters * (1 + waste);
    const variants = [...map.values()].filter(v => String(v._id) === String(p._id) || m.variantGroup && v.scanSpace?.variantGroup === m.variantGroup && v.scanSpace?.materialType === 'paint' && v.scanSpace?.color === m.color && v.scanSpace?.coveragePerLiter === coverage);
    const packages = optimizePackages(required, variants.map(v => ({
      id: String(v._id),
      volume: v.scanSpace?.packageVolume ?? 4,
      price: v.sellingPrice,
      stock: Math.max(0, availableFn(v._id) - (lines.get(String(v._id))?.quantity || 0))
    })));
    packages.forEach(q => addLine(q.productId, q.quantity));
    calculations.push({
      kind: 'paint',
      name: p.name,
      area: g.net,
      grossArea: g.gross,
      openingArea: g.openings,
      coats,
      coverage,
      waste,
      rawRequirement: rawLiters,
      required,
      unit: 'L',
      packages
    });
  }
  if (room.floorMaterial.productId) {
    const p = getProd(room.floorMaterial.productId);
    const m = p.scanSpace;
    if (!['tile', 'wood', 'vinyl'].includes(m.materialType)) {
      throw new Error('Select a flooring product for the floor.');
    }
    const coverage = validateNumber(m.coveragePerPack, 0.01, 100, 'Floor coverage');
    const waste = room.floorMaterial.waste;
    const required = areas.floor * (1 + waste);
    const quantity = Math.ceil(required / coverage - 1e-8);
    addLine(String(p._id), quantity);
    calculations.push({
      kind: 'floor',
      name: p.name,
      area: areas.floor,
      coverage,
      waste,
      rawRequirement: areas.floor,
      required,
      quantity,
      unit: 'm²'
    });
  }
  room.placedProducts.forEach(o => {
    if (o.productId && map.has(o.productId)) {
      const p = getProd(o.productId);
      if (p.scanSpace?.materialType === 'object') {
        addLine(o.productId, 1);
      }
    }
  });
  const items = [...lines.values()].map(l => ({
    ...l,
    total: Math.round(l.quantity * l.unitPrice * 100) / 100,
    inStock: l.quantity <= l.available
  }));
  return {
    areas,
    calculations,
    items,
    total: Math.round(items.reduce((s, l) => s + l.total, 0) * 100) / 100,
    canAdd: items.length > 0 && items.every(l => l.inStock),
    currency: 'PHP',
    estimatedAt: new Date().toISOString()
  };
}
