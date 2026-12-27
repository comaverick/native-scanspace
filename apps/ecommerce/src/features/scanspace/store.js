import { create } from 'zustand';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';
import { splitName, STORE_PRODUCTS } from '@/data/catalog';
import { randomUuid } from '@/lib/crypto';
import { storageGet, storageRemove, storageSet } from '@/lib/storage';
import { asScanned, clone, material, normalizeRoom, rectangle, scannedPlacementValid, surfaceAreas } from './core/domain';
import { floorFinishes, paintColors, sanitizeScanCustomization } from './core/finishCatalog';
import { putProduct } from './core/roomProducts';

const DRAFT_KEY = 'scanspace:draft-v1';
const SAVED_SPACES_KEY = 'scanspace:saved-spaces-v1';

export function sampleRoom() {
  const room = rectangle(4.8, 4.0, 2.7);
  room.name = 'Studio living room';
  room.scanMetadata.mode = 'sample';
  room.scanMetadata.deviceInfo = 'Anchor Studio Sample';
  room.walls[0].material = material({
    color: '#a0afa4',
    kind: 'paint',
    productId: 'prod-paint-sage-4l',
    coats: 2,
    waste: 0.1
  });
  room.walls[1].material = material({
    color: '#eee8dd',
    kind: 'paint',
    productId: 'prod-paint-warm-white-4l',
    coats: 2,
    waste: 0.1
  });
  room.walls[2].material = material({
    color: '#eee8dd',
    kind: 'paint',
    productId: 'prod-paint-warm-white-4l',
    coats: 2,
    waste: 0.1
  });
  room.walls[3].material = material({
    color: '#eee8dd',
    kind: 'paint',
    productId: 'prod-paint-warm-white-4l',
    coats: 2,
    waste: 0.1
  });
  room.walls[0].openings = [{
    id: 'demo-window',
    type: 'window',
    offset: 1.6,
    bottom: 1.0,
    width: 1.6,
    height: 1.25
  }];
  room.walls[2].openings = [{
    id: 'demo-door',
    type: 'door',
    offset: 0.35,
    bottom: 0,
    width: 0.9,
    height: 2.1
  }];
  room.floorMaterial = material({
    kind: 'wood',
    color: '#b99d7a',
    productId: 'prod-floor-oak',
    tileSize: 0.22,
    waste: 0.1
  });
  room.placedProducts = [{
    id: 'demo-sofa',
    productId: 'prod-obj-sofa',
    name: '3-Seater Linen Living Sofa',
    modelUrl: '',
    position: {
      x: 2.4,
      y: 0,
      z: 0.8
    },
    rotation: 0,
    dimensions: {
      width: 2.3,
      height: 0.85,
      depth: 0.9
    },
    color: '#bb7756'
  }, {
    id: 'demo-table',
    productId: 'prod-obj-table',
    name: 'Solid Oak Coffee Table',
    modelUrl: '',
    position: {
      x: 2.4,
      y: 0,
      z: 2.1
    },
    rotation: 0,
    dimensions: {
      width: 1.15,
      height: 0.42,
      depth: 0.6
    },
    color: '#886444'
  }, {
    id: 'demo-cabinet',
    productId: 'prod-obj-cabinet',
    name: 'Modular Base Utility Cabinet',
    modelUrl: '',
    position: {
      x: 4.35,
      y: 0,
      z: 2.1
    },
    rotation: Math.PI / 2,
    dimensions: {
      width: 1.5,
      height: 0.85,
      depth: 0.45
    },
    color: '#b2956e'
  }];
  return normalizeRoom(room);
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function parseImportedScanSpaceJson(rawText, fileName = '') {
  if (/^(?:cdx-)?scanspace-debug-/i.test(fileName)) {
    throw new Error('This is a scan-diagnostics file, not a ScanSpace room or scan export.');
  }
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('This file is not valid JSON.');
  }
  if (parsed?.capture && typeof parsed.capture === 'object') {
    throw new Error('This is a scan-diagnostics file, not a ScanSpace room or scan export.');
  }
  if (parsed?.format === 'scanspace-scan' || parsed?.format === 'scanspace-partial-surface') {
    const src = parsed.scan || {};
    const customization = sanitizeScanCustomization(src.customization);
    const name = String(src.name || 'Imported ScanSpace scan').slice(0, 120);
    const pointCount = Number(src.pointCount) || 2400;
    const meshObj = src.mesh;
    const triangleCount = Number(meshObj?.triangleCount) || Math.round(pointCount * 1.4);
    const colorCoverage = Number(meshObj?.colorCoverage) || 88;
    const pointsPreview = [];
    // Generate representative 3D room corner preview points from scan metadata
    for (let i = 0; i < 64; i++) {
      const t = i / 64;
      const wall = i % 2 === 0;
      pointsPreview.push({
        x: wall ? t * 4 : i % 8 * 0.5,
        y: wall ? i * 7 % 10 * 0.24 : 0,
        z: wall ? 0 : Math.floor(i / 8) * 0.45,
        color: wall ? '#d9d4cb' : '#b99d7a'
      });
    }
    return {
      kind: 'scan',
      scan: {
        id: randomUuid(),
        name,
        reason: String(src.reason || 'Imported measured surface scan ready for finish planning.'),
        pointCount,
        triangleCount,
        colorCoverage,
        hasWallSurface: true,
        hasFloorSurface: true,
        customization,
        pointsPreview,
        rawJson: rawText
      }
    };
  }
  const candidate = parsed?.room || parsed;
  if (!candidate || !Array.isArray(candidate.floorPolygon)) {
    throw new Error('This file does not contain a ScanSpace room or scan. Choose a saved ScanSpace JSON export.');
  }
  return {
    kind: 'room',
    room: normalizeRoom(candidate)
  };
}

export async function exportJsonFile(fileName, contents) {
  if (Platform.OS === 'web') {
    const blob = new Blob([contents], {
      type: 'application/json'
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return;
  }
  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, '-');
  const file = new File(Paths.cache, safeName);
  file.write(contents);
  const available = await Sharing.isAvailableAsync();
  if (!available) {
    throw new Error('File sharing is not available on this device.');
  }
  await Sharing.shareAsync(file.uri, {
    mimeType: 'application/json',
    dialogTitle: 'Export ScanSpace Room',
    UTI: 'public.json'
  });
}

/**
 * Saved rooms hold full paths to their scan files, and iOS may give the app's folder a new id when the app is updated
 * (the files move along, the saved paths do not): points them at the folder the app has now.
 */
function withCurrentAppFolder(json) {
  if (Platform.OS !== 'ios') return json;
  const now = /\/Containers\/Data\/Application\/([0-9a-f-]{36})\//i.exec(Paths.document.uri)?.[1];
  return now ? json.replace(/(\/Containers\/Data\/Application\/)[0-9a-f-]{36}(?=\/)/gi, `$1${now}`) : json;
}

function persistSpaces(spaces) {
  void storageSet(SAVED_SPACES_KEY, JSON.stringify(spaces));
}

function persistDraft(room) {
  if (room) {
    void storageSet(DRAFT_KEY, JSON.stringify(room));
  } else {
    void storageRemove(DRAFT_KEY);
  }
}

/**
 * Rooms saved before their walls and floor remembered how they were scanned: a store product or one of the app's colours
 * (other than those a scan starts with) was chosen, so it still shows, and can be taken off again.
 */
const SCANNED_WALL = '#eee8dd';
const SCANNED_FLOOR = '#b99d7a';
function withScannedLooks(raw) {
  if (!raw?.scanMesh || !Array.isArray(raw.walls)) return raw;
  const has = (choices, look) => choices.some(c => c.color.toLowerCase() === String(look.color).toLowerCase());
  const room = clone(raw);
  room.walls.forEach((wall, i) => {
    const look = wall.material;
    if (!look || wall.scannedMaterial) return;
    const base = raw.scanMesh.wallBaseColors?.[i] || SCANNED_WALL;
    if (look.productId || (look.paintFinish || 'Matte') !== 'Matte' || (has(paintColors, look) && ![base, SCANNED_WALL].includes(look.color.toLowerCase()))) wall.scannedMaterial = material({ color: base });
  });
  const look = room.floorMaterial;
  if (look && !room.scannedFloorMaterial && (look.productId || look.rotation || (look.kind || 'wood') !== 'wood' || (has(floorFinishes, look) && look.color.toLowerCase() !== SCANNED_FLOOR))) {
    room.scannedFloorMaterial = material({ kind: 'wood', color: SCANNED_FLOOR, tileSize: 0.22 });
  }
  return room;
}

/** The cloud mesh's walls and ceiling, only where the room still has the scan's own values (never over a user's edit). */
function applyRoomFit(room, fit) {
  if (!fit || typeof fit !== 'object') return room;
  const same = (p, q) => Array.isArray(p) && Array.isArray(q) && p.length === q.length
    && p.every((a, i) => Math.abs(a.x - q[i].x) <= 0.01 && Math.abs(a.z - q[i].z) <= 0.01);
  const fitted = clone(room);
  let changed = false;
  // (previousFloorPolygon, previousCeilingHeight: what an earlier cloud result for this scan had moved them to)
  if (Array.isArray(fit.floorPolygon) && (same(room.floorPolygon, fit.fromFloorPolygon) || same(room.floorPolygon, fit.previousFloorPolygon))) {
    fitted.floorPolygon = fit.floorPolygon.map(p => ({ x: Number(p.x), z: Number(p.z) }));
    changed = true;
  }
  const ceil = Number(fit.ceilingHeight);
  const height = Number(room.ceilingHeight ?? 2.7);
  if (Number.isFinite(ceil) && [fit.fromCeilingHeight, fit.previousCeilingHeight].some(from => Math.abs(height - Number(from)) <= 0.011)) {
    fitted.ceilingHeight = ceil;
    changed = true;
  }
  if (!changed) return room;
  // (pieces cut in the old outline that stand outside the new one: they are cut again, they must not hold the walls)
  fitted.placedProducts = (fitted.placedProducts || []).filter(o => o.kind !== 'scanned'
    || (scannedPlacementValid(o, fitted.floorPolygon) && (o.position.y || 0) + o.dimensions.height <= fitted.ceilingHeight));
  try {
    normalizeRoom(fitted);
    return fitted;
  } catch {
    return room; // e.g. a door that would no longer fit its shorter wall
  }
}

export const useScanSpaceStore = create((set, get) => ({
  hydrated: false,
  draft: null,
  savedSpaces: [],
  activeSpaceId: null,
  room: null,
  original: null,
  reviewDraft: null,
  activeScan: null,
  history: [],
  future: [],
  selected: null,
  mode: 'orbit',
  before: false,
  // A product somebody wants to see in a room (from its page in the shop): the next room that is opened gets it
  wantedProductId: null,
  // What became of it: { text, failed }, said when the room is on the screen
  wantedNote: null,
  hydrate: async () => {
    let draft = null;
    let savedSpaces = [];
    try {
      const rawDraft = await storageGet(DRAFT_KEY);
      if (rawDraft) draft = normalizeRoom(JSON.parse(withCurrentAppFolder(rawDraft)));
    } catch {
      draft = null;
    }
    try {
      const rawSaved = await storageGet(SAVED_SPACES_KEY);
      if (rawSaved) {
        const parsed = JSON.parse(withCurrentAppFolder(rawSaved));
        if (Array.isArray(parsed)) savedSpaces = parsed;
      }
    } catch {
      savedSpaces = [];
    }
    set({
      draft,
      savedSpaces,
      hydrated: true
    });
  },
  setReviewDraft: room => set({
    reviewDraft: room
  }),
  applyEnhancedScanMesh: (rawCaptureUri, enhancedScanMesh) => {
    if (!rawCaptureUri || !enhancedScanMesh) return;
    const state = get();
    const patchRoom = candidate => {
      if (!candidate || candidate.scanMesh?.rawCaptureUri !== rawCaptureUri) return candidate;
      const { roomFit, ...scanMesh } = enhancedScanMesh;
      let next = clone(candidate);
      next.scanMesh = scanMesh;
      if (enhancedScanMesh.cloudModel && next.scanMetadata) {
        const baseInfo = String(next.scanMetadata.deviceInfo || 'Apple ARKit').replace(/\s*\+\s*Cloud DA3.*$/, '');
        next.scanMetadata.deviceInfo = `${baseInfo} + Cloud DA3`;
      }
      next = applyRoomFit(next, roomFit);
      return normalizeRoom(next);
    };

    const nextReviewDraft = patchRoom(state.reviewDraft);
    const nextRoom = patchRoom(state.room);
    const nextOriginal = patchRoom(state.original);
    const nextDraft = patchRoom(state.draft);
    let savedChanged = false;
    const nextSavedSpaces = state.savedSpaces.map(item => {
      if (item?.kind !== 'room' || item.room?.scanMesh?.rawCaptureUri !== rawCaptureUri) return item;
      const updated = patchRoom(item.room);
      if (!updated) return item;
      savedChanged = true;
      return {
        ...item,
        updatedAt: new Date().toISOString(),
        byteSize: JSON.stringify(updated).length,
        room: updated
      };
    });

    if (nextDraft && nextDraft !== state.draft) {
      persistDraft(nextDraft);
    }
    if (savedChanged) {
      persistSpaces(nextSavedSpaces);
    }

    set({
      ...(nextReviewDraft !== state.reviewDraft ? { reviewDraft: nextReviewDraft } : {}),
      ...(nextRoom !== state.room ? { room: nextRoom } : {}),
      ...(nextOriginal !== state.original ? { original: nextOriginal } : {}),
      ...(nextDraft !== state.draft ? { draft: nextDraft } : {}),
      ...(savedChanged ? { savedSpaces: nextSavedSpaces } : {})
    });
  },
  wantProduct: id => set({
    wantedProductId: id
  }),
  openRoom: (raw, spaceId = null) => {
    const normalized = normalizeRoom(withScannedLooks(raw));
    const wanted = STORE_PRODUCTS.find(p => p._id === get().wantedProductId && p.scanSpace?.enabled);
    let room = normalized;
    let selected = null;
    let wantedNote = null;
    if (wanted) {
      const kind = wanted.scanSpace.materialType;
      const { title } = splitName(wanted.name);
      try {
        const changed = clone(normalized);
        selected = putProduct(changed, wanted);
        room = normalizeRoom(changed);
        wantedNote = { text: kind === 'object' ? `In the middle of the room: ${title}. Drag it to its place.` : `On ${kind === 'paint' ? 'all walls' : 'the floor'}: ${title}. Undo takes it off.` };
      } catch (err) {
        selected = null;
        wantedNote = { failed: true, text: err instanceof Error ? err.message : `${title} could not be put in this room.` };
      }
    }
    persistDraft(room);
    set({
      room,
      original: asScanned(clone(normalized)),
      draft: room,
      activeSpaceId: spaceId,
      history: room === normalized ? [] : [normalized],
      future: [],
      selected,
      mode: selected && !['walls', 'floor'].includes(selected) ? 'top' : normalized.scanMesh ? 'first' : 'orbit',
      before: false,
      wantedProductId: null,
      wantedNote
    });
  },
  openScan: (scan, spaceId = null) => {
    set({
      activeScan: scan,
      activeSpaceId: spaceId
    });
  },
  updateActiveScanCustomization: customization => {
    const current = get().activeScan;
    if (!current) return;
    set({
      activeScan: {
        ...current,
        customization: sanitizeScanCustomization(customization)
      }
    });
  },
  edit: change => {
    const state = get();
    if (!state.room) return;
    const next = clone(state.room);
    change(next);
    const normalized = normalizeRoom(next);
    persistDraft(normalized);
    set({
      room: normalized,
      draft: normalized,
      history: [...state.history.slice(-39), state.room],
      future: [],
      before: false
    });
  },
  undo: () => {
    const state = get();
    if (!state.history.length || !state.room) return;
    const prev = state.history[state.history.length - 1];
    persistDraft(prev);
    set({
      room: prev,
      draft: prev,
      history: state.history.slice(0, -1),
      future: [state.room, ...state.future].slice(0, 40)
    });
  },
  redo: () => {
    const state = get();
    if (!state.future.length || !state.room) return;
    const next = state.future[0];
    persistDraft(next);
    set({
      room: next,
      draft: next,
      history: [...state.history, state.room].slice(-40),
      future: state.future.slice(1)
    });
  },
  select: selected => set({
    selected
  }),
  setMode: mode => set({
    mode
  }),
  toggleBefore: () => set(s => ({
    before: !s.before
  })),
  resetDesign: () => {
    const state = get();
    if (!state.original || !state.room) return;
    const restored = clone(state.original);
    persistDraft(restored);
    set({
      room: restored,
      draft: restored,
      history: [...state.history.slice(-39), state.room],
      future: [],
      before: false
    });
  },
  saveCurrentRoomToDevice: customName => {
    const state = get();
    if (!state.room) return null;
    const roomCopy = clone(state.room);
    if (customName && customName.trim()) {
      roomCopy.name = customName.trim().slice(0, 100);
    }
    const normalized = normalizeRoom(roomCopy);
    const stats = surfaceAreas(normalized);
    const json = JSON.stringify(normalized);
    const id = state.activeSpaceId || randomUuid();
    const record = {
      id,
      kind: 'room',
      name: normalized.name,
      updatedAt: new Date().toISOString(),
      floorArea: stats.floor,
      wallCount: normalized.walls.length,
      byteSize: json.length,
      room: normalized
    };
    const nextList = [record, ...state.savedSpaces.filter(item => item.id !== id)].slice(0, 30);
    persistSpaces(nextList);
    persistDraft(normalized);
    set({
      room: normalized,
      draft: normalized,
      savedSpaces: nextList,
      activeSpaceId: id
    });
    return record;
  },
  saveCurrentScanToDevice: customName => {
    const state = get();
    if (!state.activeScan) return null;
    const scanCopy = {
      ...state.activeScan,
      name: customName?.trim() ? customName.trim().slice(0, 100) : state.activeScan.name
    };
    const json = JSON.stringify(scanCopy);
    const id = state.activeSpaceId || scanCopy.id || randomUuid();
    const record = {
      id,
      kind: 'scan',
      name: scanCopy.name,
      updatedAt: new Date().toISOString(),
      byteSize: json.length,
      scan: scanCopy
    };
    const nextList = [record, ...state.savedSpaces.filter(item => item.id !== id)].slice(0, 30);
    persistSpaces(nextList);
    set({
      activeScan: scanCopy,
      savedSpaces: nextList,
      activeSpaceId: id
    });
    return record;
  },
  deleteSavedSpace: id => {
    const state = get();
    const nextList = state.savedSpaces.filter(item => item.id !== id);
    persistSpaces(nextList);
    set({
      savedSpaces: nextList,
      activeSpaceId: state.activeSpaceId === id ? null : state.activeSpaceId
    });
  },
  clearDraft: () => {
    persistDraft(null);
    set({
      draft: null
    });
  }
}));
