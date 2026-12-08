import { File } from 'expo-file-system';
import { Platform } from 'react-native';
import { randomUuid } from '@/lib/crypto';
import { surfaceAreas } from './domain';

export const SUPABASE_URL =
  process.env.EXPO_PUBLIC_SUPABASE_URL || 'https://mvyikzmpppigubpthipn.supabase.co';

export const SUPABASE_PUBLISHABLE_KEY =
  process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  'sb_publishable_RSPxWy-wgaC8XfRjxJAYPg_FxTB1WJU';

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

let cloudSyncState = {
  status: 'idle',
  scanId: '',
  bundleBytes: 0,
  error: ''
};

const listeners = new Set();

function emitCloudSyncState(nextPatch) {
  cloudSyncState = {
    ...cloudSyncState,
    ...nextPatch
  };
  for (const listener of listeners) {
    try {
      listener(cloudSyncState);
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function getScanCloudSyncState() {
  return cloudSyncState;
}

export function subscribeScanCloudSync(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  listener(cloudSyncState);
  return () => {
    listeners.delete(listener);
  };
}

function uriBasename(uri) {
  if (typeof uri !== 'string') return '';
  const clean = uri.split('?')[0];
  const parts = clean.split('/');
  return parts[parts.length - 1] || '';
}

function buildCompactManifest(room) {
  const sm = room?.scanMesh;
  if (!sm) return null;
  return {
    version: sm.version,
    triangleCount: sm.triangleCount || 0,
    vertexCount: sm.vertexCount || 0,
    wallBaseColors: Array.isArray(sm.wallBaseColors) ? sm.wallBaseColors : [],
    rawCaptureBytes: sm.rawCaptureBytes || 0,
    rawKeyframeCount: sm.rawKeyframeCount || 0,
    keyframes: Array.isArray(sm.keyframes)
      ? sm.keyframes.map(kf => ({
          id: kf.id,
          textureFile: uriBasename(kf.textureUri),
          width: kf.width,
          height: kf.height,
          vertexOffset: kf.vertexOffset,
          vertexCount: kf.vertexCount,
          indexOffset: kf.indexOffset,
          indexCount: kf.indexCount,
          colorGain: Array.isArray(kf.colorGain) ? kf.colorGain : [1, 1, 1]
        }))
      : []
  };
}

async function uploadStorageBinary(objectPath, bytes) {
  const url = `${SUPABASE_URL}/storage/v1/object/scan-captures/${objectPath}`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}`,
      'Content-Type': 'application/octet-stream',
      'x-upsert': 'true'
    },
    body: bytes
  });
  if (!resp.ok) {
    const detail = await resp.text().catch(() => '');
    throw new Error(`Storage upload failed (${resp.status}): ${detail.slice(0, 140)}`);
  }
}

/**
 * Automatically uploads a completed ARKit raw scan capture bundle (`raw_scan.scraw`)
 * and compiled `mesh.bin` + metadata to Supabase so scans can be re-reconstructed
 * and visually debugged offline on desktop.
 */
export async function uploadRawScanCapture(room) {
  if (Platform.OS === 'web' || !room?.scanMesh?.rawCaptureUri) {
    return null;
  }

  const scanId = randomUuid();
  emitCloudSyncState({
    status: 'uploading',
    scanId,
    bundleBytes: Number(room.scanMesh.rawCaptureBytes) || 0,
    error: ''
  });

  try {
    const rawFile = new File(room.scanMesh.rawCaptureUri);
    const rawBytes = await rawFile.bytes();
    if (!rawBytes || rawBytes.byteLength === 0) {
      throw new Error('Raw scan bundle is empty.');
    }
    if (rawBytes.byteLength > MAX_UPLOAD_BYTES) {
      throw new Error('Raw scan bundle exceeds 50 MB upload cap.');
    }

    const bundlePath = `${scanId}/raw_scan.scraw`;
    await uploadStorageBinary(bundlePath, rawBytes);

    let meshPath = null;
    let meshBytesLen = 0;
    if (room.scanMesh.meshUri) {
      try {
        const meshFile = new File(room.scanMesh.meshUri);
        const meshBytes = await meshFile.bytes();
        if (meshBytes && meshBytes.byteLength > 0 && meshBytes.byteLength <= MAX_UPLOAD_BYTES) {
          const candidatePath = `${scanId}/mesh.bin`;
          await uploadStorageBinary(candidatePath, meshBytes);
          meshPath = candidatePath;
          meshBytesLen = meshBytes.byteLength;
        }
      } catch {
        // Optional mesh.bin upload failure should not abort raw scan sync
      }
    }

    let floorArea = 0;
    try {
      floorArea = surfaceAreas(room).floor || 0;
    } catch {
      floorArea = 0;
    }

    const payload = {
      id: scanId,
      room_name: String(room.name || 'ARKit Scanned Room').slice(0, 100),
      device_label: String(room.scanMetadata?.deviceInfo || 'iPhone ARKit').slice(0, 80),
      keyframe_count: Number(room.scanMesh.rawKeyframeCount || room.scanMesh.keyframes?.length || 0),
      floor_area_m2: Math.round(floorArea * 100) / 100,
      ceiling_height_m: Math.round((Number(room.ceilingHeight) || 2.6) * 1000) / 1000,
      bundle_path: bundlePath,
      bundle_bytes: rawBytes.byteLength,
      mesh_path: meshPath,
      mesh_bytes: meshBytesLen,
      metadata: {
        floorPolygon: Array.isArray(room.floorPolygon) ? room.floorPolygon : [],
        scanMetadata: room.scanMetadata || {},
        scanMesh: buildCompactManifest(room)
      }
    };

    const dbResp = await fetch(`${SUPABASE_URL}/rest/v1/scan_captures`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_PUBLISHABLE_KEY,
        Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal'
      },
      body: JSON.stringify(payload)
    });
    if (!dbResp.ok) {
      const detail = await dbResp.text().catch(() => '');
      throw new Error(`Database insert failed (${dbResp.status}): ${detail.slice(0, 140)}`);
    }

    emitCloudSyncState({
      status: 'synced',
      scanId,
      bundleBytes: rawBytes.byteLength,
      error: ''
    });
    return {
      scanId,
      bundleBytes: rawBytes.byteLength
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Cloud upload failed.';
    emitCloudSyncState({
      status: 'error',
      scanId,
      error: message
    });
    return null;
  }
}
