import { Platform } from 'react-native';
import { material, normalizeRoom } from './domain';

/**
 * The laptop's scanned rooms in the app's web build (`expo start --web`, see metro.config.js):
 * the same files the laptop viewer shows, opened as a cloud room the phone has downloaded. Web only; [] elsewhere or
 * when the dev server has none.
 */
export async function listLaptopRooms() {
  if (Platform.OS !== 'web') return [];
  try {
    const resp = await fetch('/laptop-rooms/index.json', { cache: 'no-store' });
    if (!resp.ok) return [];
    const rooms = await resp.json();
    return Array.isArray(rooms) ? rooms.filter(r => r && typeof r.key === 'string') : [];
  } catch {
    return [];
  }
}

async function json(url) {
  const resp = await fetch(url, { cache: 'no-cache' });
  return resp.ok ? resp.json() : null;
}

/** The room as the editor opens it: walls from the floor outline, the cloud mesh with its second stage. */
export async function openLaptopRoom(key, name) {
  const base = `/laptop-rooms/${encodeURIComponent(key)}`;
  const preview = await json(`${base}/room-preview.json`);
  const meta = preview?.metadata;
  if (!meta?.scanMesh || !Array.isArray(meta.floorPolygon)) throw new Error('This room has no scan files.');
  const [pieces, regroup, labels, patches, flat, crisp, openings] = await Promise.all([
    json(`${base}/rebuilt/pieces.json`).catch(() => null),
    fetch(`${base}/rebuilt/regroup.json`, { method: 'HEAD' }).then(r => r.ok).catch(() => false),
    fetch(`${base}/rebuilt/photo_labels.json`, { method: 'HEAD' }).then(r => r.ok).catch(() => false),
    fetch(`${base}/holefill/patches.glb`, { method: 'HEAD' }).then(r => r.ok).catch(() => false),
    fetch(`${base}/holefill/flat.glb`, { method: 'HEAD' }).then(r => r.ok).catch(() => false),
    fetch(`${base}/splats/crisp.bin`, { method: 'HEAD' }).then(r => r.ok).catch(() => false),
    json(`${base}/rebuilt/openings.json`).catch(() => null)
  ]);
  const polygon = meta.floorPolygon.map(p => ({ x: Math.round(p.x * 100) / 100, z: Math.round(p.z * 100) / 100 }));
  const ceiling = Math.max(1.9, Math.min(6, Math.round((preview.ceiling_height_m || 2.6) * 100) / 100));
  const sm = meta.scanMesh;
  return normalizeRoom({
    name: name || preview.room_name || 'Scanned room',
    floorPolygon: polygon,
    ceilingHeight: ceiling,
    floorMaterial: material({ kind: 'wood', color: '#b99d7a', tileSize: 0.22 }),
    walls: polygon.map((start, idx) => ({
      id: `wall-${idx}`,
      start,
      end: polygon[(idx + 1) % polygon.length],
      height: ceiling,
      inferred: false,
      openings: [],
      material: material({ color: sm.wallBaseColors?.[idx] || '#eee8dd', kind: 'paint' })
    })),
    placedProducts: [],
    capturedMesh: [],
    scanMesh: {
      ...sm,
      meshUri: `${base}/mesh.bin`,
      keyframes: sm.keyframes.map(kf => ({ ...kf, textureUri: `${base}/${kf.textureFile}` })),
      cloudEnhanced: true,
      cloudModel: sm.cloudModel || 'laptop',
      ...(/^[0-9a-f-]{36}$/i.test(preview.id || '') ? { cloudScanId: preview.id } : {}),
      segmentMeshUri: `${base}/mesh.bin`,
      ...(labels ? { photoLabelsUri: `${base}/rebuilt/photo_labels.json` } : {}),
      ...(patches ? { holePatchesUri: `${base}/holefill/patches.glb` } : {}),
      ...(flat ? { flatSheetsUri: `${base}/holefill/flat.glb` } : {}),
      ...(regroup ? { regroupUri: `${base}/rebuilt/regroup.json` } : {}),
      ...(openings ? { wallOpenings: openings } : {}),
      ...(crisp ? { crispUri: `${base}/splats/crisp.bin` } : {}),
      rebuiltPieces: (Array.isArray(pieces) ? pieces : []).map(e => ({ id: e.id, uri: `${base}/rebuilt/${e.file}` }))
    },
    scanMetadata: {
      mode: 'lidar',
      depthSupported: true,
      capturedColorSupported: true,
      depthFrames: 0,
      pointCount: 0,
      confidence: 0.95,
      partial: false,
      coverage: 100,
      inferredWallCount: 0,
      deviceInfo: 'Laptop room files'
    }
  });
}
