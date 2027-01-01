import { File } from 'expo-file-system';
import { Platform } from 'react-native';
import { randomUuid } from '@/lib/crypto';
import { sanitizeWallOpenings, surfaceAreas } from './domain';
import { SCAN_DEBUG_RECORDING } from './scanDebug';

export const SUPABASE_URL =
  process.env.EXPO_PUBLIC_SUPABASE_URL || 'https://mvyikzmpppigubpthipn.supabase.co';

export const SUPABASE_PUBLISHABLE_KEY =
  process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  'sb_publishable_RSPxWy-wgaC8XfRjxJAYPg_FxTB1WJU';

export const DA3_CLOUD_URL = (
  process.env.EXPO_PUBLIC_DA3_CLOUD_URL ||
  'https://maverickhalili--scanspace-da3-da3worker-enhance-scan.us-east.modal.run'
).trim();

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const SCR1_MAGIC = 0x53435231;

// Valid 16x16 warm neutral (#e8e2d8) fallback JPEG for any residual hole_fill tris
const HOLE_FILL_JPEG_B64 =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0dHx8fExciJCIeJBweHx7/2wBDAQUFBQcGBw4ICA4eFBEUHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh7/wAARCAAQABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD6eooorlNj/9k=';

const B64_LOOKUP = (() => {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < chars.length; i++) table[chars.charCodeAt(i)] = i;
  return table;
})();

function base64ToUint8Array(b64) {
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, '');
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((clean.length * 3) / 4 - pad);
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64_LOOKUP[clean.charCodeAt(i)] ?? 0;
    const b = B64_LOOKUP[clean.charCodeAt(i + 1)] ?? 0;
    const c = B64_LOOKUP[clean.charCodeAt(i + 2)] ?? 0;
    const d = B64_LOOKUP[clean.charCodeAt(i + 3)] ?? 0;
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    if (p < out.length) out[p++] = (triple >> 16) & 255;
    if (p < out.length) out[p++] = (triple >> 8) & 255;
    if (p < out.length) out[p++] = triple & 255;
  }
  return out;
}

function extractJpegsFromSCR1(rawBytes, neededIndices) {
  const u8 = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  if (u8.byteLength < 12) {
    throw new Error('SCR1 container truncated.');
  }
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const magic = view.getUint32(0, true);
  const version = view.getUint32(4, true);
  const headerLen = view.getUint32(8, true);
  if (magic !== SCR1_MAGIC || version !== 1 || 12 + headerLen > u8.byteLength) {
    throw new Error('Invalid SCR1 capture container.');
  }
  const headerJson = new TextDecoder().decode(u8.subarray(12, 12 + headerLen));
  const header = JSON.parse(headerJson);
  const payloadBase = 12 + headerLen;
  const keyframes = Array.isArray(header?.keyframes) ? header.keyframes : [];
  const extracted = new Map();
  for (const kfIdx of neededIndices) {
    const kf = keyframes[kfIdx];
    if (!kf || !(kf.jpegLength > 0)) continue;
    const start = payloadBase + kf.jpegOffset;
    const end = start + kf.jpegLength;
    if (start >= payloadBase && end <= u8.byteLength) {
      extracted.set(kfIdx, u8.slice(start, end));
    }
  }
  return extracted;
}

let cloudSyncState = {
  status: 'idle',
  scanId: '',
  bundlePath: '',
  bundleBytes: 0,
  geoPhotoCount: 0,
  keyframeCount: 0,
  error: '',
  // Progress for the loading screen (see scanProgress.js). Phone phases: upload, queued, finish, done. Worker
  // phases come from {scanId}/progress.json: download, prepare, depth, mesh, save, then outlines, fill.
  phase: '',
  phaseStartedAt: 0,
  phaseDone: 0,
  phaseTotal: 0,
  phaseDoneAt: 0,
  cloudStartedAt: 0,
  workerProgress: false,
  // The scan (its rawCaptureUri) the cloud still works on: opened early, its room says so
  unfinishedUri: ''
};

function phasePatch(phase, extra = {}) {
  const now = Date.now();
  return { phase, phaseStartedAt: now, phaseDone: 0, phaseTotal: 0, phaseDoneAt: now, ...extra };
}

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
    rawGeoCount: sm.rawGeoCount || 0,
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

async function downloadStorageBinary(objectPath, fresh = false) {
  const url = `${SUPABASE_URL}/storage/v1/object/scan-captures/${objectPath}`;
  const resp = await fetch(url, {
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}`,
      ...(fresh ? { 'Cache-Control': 'no-cache' } : {})
    },
    ...(fresh ? { cache: 'no-store' } : {})
  });
  if (!resp.ok) {
    const detail = await resp.text().catch(() => '');
    throw new Error(`Storage download failed (${resp.status}): ${detail.slice(0, 140)}`);
  }
  return new Uint8Array(await resp.arrayBuffer());
}

async function downloadFilledSurfaces(folder, planes, scanDir) {
  const out = [];
  for (const p of planes) {
    const bytes = await downloadStorageBinary(`${folder}/${p.file}`);
    const textureUri = `${scanDir}/da3_fill_${p.name}.jpg`;
    await new File(textureUri).write(bytes);
    out.push({ ...p, textureUri });
  }
  return { planes: out };
}

const PROGRESS_POLL_MS = 2500;

/**
 * Reads the worker's {scanId}/progress.json while the DA3 call runs, and moves the sync state's phase along.
 * Reports from an earlier call for the same scan carry another progressId and are ignored. `onStage2Failed` is called when the
 * second stage reports that it failed. Returns a stop function.
 */
function watchWorkerProgress(scanId, progressId, onStage2Failed) {
  let stopped = false;
  let lastKey = '';
  let lastDone = -1;
  void (async () => {
    while (!stopped) {
      await new Promise(resolve => setTimeout(resolve, PROGRESS_POLL_MS));
      if (stopped) break;
      let report;
      try {
        const resp = await fetch(`${SUPABASE_URL}/storage/v1/object/scan-captures/${scanId}/progress.json`, {
          headers: {
            apikey: SUPABASE_PUBLISHABLE_KEY,
            Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}`,
            'Cache-Control': 'no-cache'
          },
          cache: 'no-store'
        });
        if (!resp.ok) continue;
        report = await resp.json();
      } catch {
        continue;
      }
      if (stopped || cloudSyncState.scanId !== scanId || cloudSyncState.status !== 'enhancing') continue;
      if (report?.progressId !== progressId || typeof report.stage !== 'string') continue;
      if (report.stage === 'stage2_failed') {
        onStage2Failed?.();
        break;
      }
      const done = Number(report.done) || 0;
      const total = Number(report.total) || 0;
      // A depth retry after running out of GPU memory starts its chunks again with a new attempt number
      const key = `${report.stage}:${Number(report.attempt) || 0}`;
      if (key !== lastKey) {
        lastKey = key;
        lastDone = done;
        emitCloudSyncState(phasePatch(report.stage, { phaseDone: done, phaseTotal: total, workerProgress: true }));
      } else if (done !== lastDone) {
        lastDone = done;
        emitCloudSyncState({ phaseDone: done, phaseTotal: total, phaseDoneAt: Date.now() });
      }
    }
  })();
  return () => {
    stopped = true;
  };
}

const FILLED_POLL_MS = 20000;
const FILLED_WAIT_MS = 8 * 60 * 1000;

/** Looks for the separate job's planes.json (uploaded after its photos) until it appears or time runs out. */
async function waitForFilledSurfaces(folder, scanDir) {
  const until = Date.now() + FILLED_WAIT_MS;
  while (Date.now() < until) {
    await new Promise(resolve => setTimeout(resolve, FILLED_POLL_MS));
    let planes;
    try {
      planes = JSON.parse(new TextDecoder().decode(await downloadStorageBinary(`${folder}/planes.json`)));
    } catch {
      continue;
    }
    if (!Array.isArray(planes) || !planes.length) return null;
    return downloadFilledSurfaces(folder, planes, scanDir).catch(() => null);
  }
  return null;
}

const STAGE2_POLL_MS = 4000;
const STAGE2_WAIT_MS = 10 * 60 * 1000;
// A new scan is shown once its second stage is in too (about 5 minutes, measured 2026-12-27), or at the latest this long
// (app in front) after the mesh
const FINAL_WAIT_SEC = 540;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Counts seconds the app is running, not the clock: after a while in the background the results get a fair look. */
async function finalWaitOver(stopped) {
  for (let sec = 0; sec < FINAL_WAIT_SEC && !stopped(); sec++) await sleep(1000);
}

/**
 * The cloud's second stage ({folder}/stage2.json is uploaded last): colours evened where photos meet (a new mesh.bin,
 * same triangles), patches for the scan's holes and for the spots moved pieces leave, and a simplified model of each
 * piece. Saved beside the mesh; returns the manifest fields that point at them, or null. `since`: the cloud's clock when
 * this scan's second stage started.
 */
async function waitForStage2(folder, scanDir, since = 0) {
  const until = Date.now() + STAGE2_WAIT_MS;
  for (let last = false; !last;) {
    last = Date.now() >= until; // (one more look after a long time in the background)
    let done = null;
    try {
      done = JSON.parse(new TextDecoder().decode(await downloadStorageBinary(`${folder}/stage2.json`, true)));
    } catch {
      // not there yet
    }
    // (an older one is an earlier run's, of another mesh)
    if (!done || (since && stage2StampOf(done) < since)) {
      if (!last) await sleep(STAGE2_POLL_MS);
      continue;
    }
    const out = await downloadStage2(folder, scanDir, done);
    return Object.keys(out.fields).length ? { ...out.fields, stage2Stamp: stage2StampOf(done) } : null;
  }
  return null;
}

const stage2StampOf = done => Math.max(0, Math.round(Number(done?.madeAt) || 0));
/** When one file of the result was made, for those that can come later than the rest; 0 without it. */
const fileStampOf = (done, file, at) => (done?.files?.includes?.(file) ? Math.max(0, Math.round(Number(done[at]) || 0)) || stage2StampOf(done) : 0);
/** ... the crisp furniture. */
const crispStampOf = done => fileStampOf(done, 'crisp.bin', 'crispAt');
/** ... the ceiling and walls as clean flat pictures. */
const flatStampOf = done => fileStampOf(done, 'flat.glb', 'flatAt');

// The crisp furniture takes the cloud some 12 minutes more than the room (an hour when its computers are busy); after
// this long nobody waits for it any more
const CRISP_WAIT_SEC = 90 * 60;
/** Whether the cloud is still at work on this result's crisp furniture. */
const crispAwaitedOf = done => done?.crisp === 'pending' && Date.now() / 1000 - stage2StampOf(done) < CRISP_WAIT_SEC;

/** The doors, windows and curtains in the walls: in the result's own list, so there is nothing to download. */
const openingsOf = done => (Array.isArray(done?.openings) ? sanitizeWallOpenings(done.openings) : []);

/** Saves the crisp furniture (what Walk draws the pieces with) beside the mesh. */
async function downloadCrisp(folder, scanDir, done) {
  const crispStamp = crispStampOf(done);
  const crispUri = `${scanDir}/da3_crisp_${crispStamp}.bin`;
  await new File(crispUri).write(await downloadStorageBinary(`${folder}/crisp.bin`, true));
  return { crispUri, crispStamp, crispAwaited: false };
}

/** Saves the clean ceiling and walls beside the mesh. */
async function downloadFlat(folder, scanDir, done) {
  const flatStamp = flatStampOf(done);
  const flatSheetsUri = `${scanDir}/da3_flat_${flatStamp}.glb`;
  await new File(flatSheetsUri).write(await downloadStorageBinary(`${folder}/flat.glb`, true));
  return { flatSheetsUri, flatStamp };
}

/** Saves a finished second stage beside the mesh: { fields: what arrived, complete: whether that is everything }. */
async function downloadStage2(folder, scanDir, done) {
  // (names carry the result's time: textures are unpacked beside their .glb once and kept, so a newer result must
  // not land on an older one's name)
  const stamp = stage2StampOf(done);
  const tag = stamp ? `_${stamp}` : '';
  const files = Array.isArray(done?.files) ? done.files : [];
  const out = {};
  let complete = false;
  try {
    if (files.includes('mesh_sl.bin')) {
      const uri = `${scanDir}/mesh_da3_sl${tag}.bin`;
      await new File(uri).write(await downloadStorageBinary(`${folder}/mesh_sl.bin`, true));
      out.meshUri = uri;
    }
    if (files.includes('patches.glb')) {
      const uri = `${scanDir}/da3_patches${tag}.glb`;
      await new File(uri).write(await downloadStorageBinary(`${folder}/patches.glb`, true));
      out.holePatchesUri = uri;
    }
    const pieces = [];
    for (const e of Array.isArray(done?.pieces) ? done.pieces : []) {
      if (!e?.id || !e?.file || !files.includes(`rebuilt/${e.file}`)) continue;
      const uri = `${scanDir}/da3_piece_${String(e.id).replace(/[^\w-]/g, '_')}${tag}.glb`;
      await new File(uri).write(await downloadStorageBinary(`${folder}/rebuilt/${e.file}`, true));
      pieces.push({ id: e.id, uri });
    }
    if (pieces.length) out.rebuiltPieces = pieces;
    // the cloud's own piece list (found in wide pictures of the scan), which the solid models were checked against
    if (files.includes('regroup.json')) {
      const uri = `${scanDir}/da3_regroup${tag}.json`;
      await new File(uri).write(await downloadStorageBinary(`${folder}/regroup.json`, true));
      out.regroupUri = uri;
    } else if (pieces.length || out.holePatchesUri) {
      out.regroupUri = ''; // (a newer result without one: the phone cuts the pieces itself)
    }
    out.wallOpenings = openingsOf(done);
    if (crispStampOf(done)) Object.assign(out, await downloadCrisp(folder, scanDir, done));
    else Object.assign(out, { crispUri: '', crispAwaited: crispAwaitedOf(done) }); // (an older one was made for other pieces)
    if (flatStampOf(done)) Object.assign(out, await downloadFlat(folder, scanDir, done));
    else out.flatSheetsUri = '';
    complete = true;
  } catch {
    // whatever arrived is used; the rest keeps the plain look
  }
  return { fields: out, complete };
}

/** The cloud id of a room's scan: the saved one, or else the newest upload of exactly the same capture size. */
async function findCloudScanId(sm) {
  if (sm.cloudScanId) return sm.cloudScanId;
  const bytes = Number(sm.rawCaptureBytes) || 0;
  if (!bytes) return '';
  const headers = { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}` };
  const resp = await fetch(`${SUPABASE_URL}/rest/v1/scan_captures?select=id&bundle_bytes=eq.${bytes}&order=created_at.desc&limit=1`, { headers });
  return resp.ok ? (await resp.json())?.[0]?.id || '' : '';
}

/**
 * A room the cloud has worked on again since this phone got it: fetches the newer hole patches and pieces, and the
 * mesh when that is another one too. Returns the manifest fields to change, or null when there is nothing newer or
 * not everything arrived (tried again next time the room is opened). `onProgress`: 'found' when there is something newer
 * to fetch ('crisp': nothing but its crisp furniture), 'failed' when it did not all arrive.
 */
export async function fetchNewerStage2(room, onProgress) {
  const sm = room?.scanMesh;
  if (Platform.OS === 'web' || !sm?.cloudEnhanced || !sm.meshUri) return null;
  let found = false;
  const failed = () => {
    if (found) onProgress?.('failed');
    return null;
  };
  try {
    const scanId = await findCloudScanId(sm);
    if (!scanId) return null;
    const folder = `${scanId}/stage2`;
    const done = JSON.parse(new TextDecoder().decode(await downloadStorageBinary(`${folder}/stage2.json`, true)));
    const stamp = stage2StampOf(done);
    const scanDir = String(sm.meshUri).slice(0, String(sm.meshUri).lastIndexOf('/'));
    if (!stamp || stamp <= (sm.stage2Stamp || 0)) {
      if (!stamp || stamp !== sm.stage2Stamp) return null;
      // the same result, its doors and windows found since, or found better: they are in the list just read
      const list = openingsOf(done);
      const openings = list.length && JSON.stringify(list) !== JSON.stringify(sm.wallOpenings || []) ? { wallOpenings: list } : null;
      // ... or its crisp furniture or its clean walls made since: only those are fetched
      const crisp = crispStampOf(done) > (sm.crispStamp || 0);
      const flat = flatStampOf(done) > (sm.flatStamp || 0);
      if (!crisp && !flat) {
        const awaited = crispAwaitedOf(done);
        if (!openings && awaited === (sm.crispAwaited === true)) return null;
        return { cloudScanId: scanId, ...openings, crispAwaited: awaited };
      }
      found = true;
      onProgress?.(flat ? 'found' : 'crisp');
      return { cloudScanId: scanId, ...openings, ...(crisp ? await downloadCrisp(folder, scanDir, done) : {}), ...(flat ? await downloadFlat(folder, scanDir, done) : {}) };
    }
    found = true;
    onProgress?.('found');
    const { fields, complete } = await downloadStage2(folder, scanDir, done);
    if (!complete || !fields.holePatchesUri) return failed();
    let mesh = null;
    // (earlier app versions kept only a room's first 80 photo sections: those rooms get the whole mesh again)
    const kept = sm.keyframes?.reduce((n, kf) => n + kf.indexCount / 3, 0) || 0;
    if (Number(done.triangleCount) !== sm.triangleCount || kept < sm.triangleCount) {
      const manifest = JSON.parse(new TextDecoder().decode(await downloadStorageBinary(`${scanId}/manifest_da3.json`, true)));
      if (manifest.triangleCount !== done.triangleCount || !sm.rawCaptureUri) return failed();
      // (the separate jobs' results are fetched here, not waited for: everything is swapped in at once)
      const { photoLabels: _l, stage2: _s, filledSurfaces: _f, ...plain } = manifest;
      mesh = await enhanceScanWithCloudDA3({
        scanId,
        bundlePath: `${scanId}/raw_scan.scraw`,
        room,
        finishedResult: { ok: true, meshPath: `${scanId}/mesh_da3.bin`, manifest: plain },
        meshTag: `_${stamp}`
      });
      if (!mesh) return failed();
    }
    // The cloud cut the pieces with the photo outlines when there are any: the phone must cut them the same way
    let photoLabelsUri = mesh ? '' : sm.photoLabelsUri;
    if (!photoLabelsUri) {
      const bytes = await downloadStorageBinary(`${scanId}/photo_labels.json`).catch(() => null);
      if (bytes) {
        photoLabelsUri = `${scanDir}/photo_labels_${stamp}.json`;
        await new File(photoLabelsUri).write(bytes);
      }
    }
    return {
      ...mesh,
      ...fields,
      cloudScanId: scanId,
      stage2Stamp: stamp,
      piecesStamp: stamp,
      pieceCut: done.cut,
      segmentMeshUri: mesh?.meshUri || sm.segmentMeshUri || sm.meshUri,
      ...(photoLabelsUri ? { photoLabelsUri } : {})
    };
  } catch {
    return failed();
  }
}

const LABELS_POLL_MS = 4000;
const LABELS_WAIT_MS = 6 * 60 * 1000;

/**
 * Looks for the separate job's photo_labels.json (photo outlines of the pieces) and saves it beside the mesh.
 * `isLast()`: true once no newer one will come (the second stage, which waits for it, is done).
 */
async function waitForPhotoLabels(objectPath, scanDir, since = 0, isLast = () => false) {
  const until = Date.now() + LABELS_WAIT_MS;
  for (let last = false; !last;) {
    if (!isLast()) await sleep(LABELS_POLL_MS);
    last = isLast() || Date.now() >= until;
    let bytes;
    try {
      bytes = await downloadStorageBinary(objectPath, true);
    } catch {
      continue;
    }
    try {
      const labels = JSON.parse(new TextDecoder().decode(bytes));
      if (since && !(Number(labels?.madeAt) >= since)) continue; // an earlier run's
      if (!Array.isArray(labels?.points) || !labels.points.length) return null;
      const uri = `${scanDir}/photo_labels.json`;
      await new File(uri).write(bytes);
      return uri;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Calls the deployed Modal Depth Anything 3 (DA3) serverless GPU worker to upgrade
 * an uploaded `raw_scan.scraw` capture into higher-accuracy `mesh_da3.bin` geometry
 * and swaps the upgraded assets seamlessly into local device storage + store state.
 */
export async function enhanceScanWithCloudDA3({ scanId, bundlePath, room, onEnhanced, finishedResult = null, meshTag = '' }) {
  if (!DA3_CLOUD_URL || Platform.OS === 'web' || !scanId || !bundlePath || !room?.scanMesh?.meshUri) {
    return null;
  }

  emitCloudSyncState({
    status: 'enhancing',
    scanId,
    bundlePath,
    error: '',
    unfinishedUri: room.scanMesh.rawCaptureUri || '',
    ...phasePatch('queued', { cloudStartedAt: Date.now(), workerProgress: false })
  });

  const progressId = randomUuid();
  let stage2Failed = false;
  const stopWatching = finishedResult ? () => {} : watchWorkerProgress(scanId, progressId, () => {
    stage2Failed = true;
  });
  try {
    let result = finishedResult;
    if (!result) {
      const resp = await fetch(DA3_CLOUD_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scanId,
          bundlePath,
          progressId,
          supabaseUrl: SUPABASE_URL,
          supabaseKey: SUPABASE_PUBLISHABLE_KEY
        })
      });
      if (!resp.ok) {
        const detail = await resp.text().catch(() => '');
        throw new Error(`DA3 worker HTTP ${resp.status}: ${detail.slice(0, 160)}`);
      }
      result = await resp.json();
    }
    if (!result?.ok || !result?.meshPath || !Array.isArray(result?.manifest?.keyframes)) {
      throw new Error(result?.error || 'DA3 cloud worker did not return a valid mesh.');
    }
    emitCloudSyncState(phasePatch('finish'));

    const meshBytes = await downloadStorageBinary(result.meshPath, !!finishedResult);
    const localMeshUri = String(room.scanMesh.meshUri);
    const lastSlash = localMeshUri.lastIndexOf('/');
    const scanDir = lastSlash >= 0 ? localMeshUri.slice(0, lastSlash) : '';
    if (!scanDir) {
      throw new Error('Could not resolve local scan directory.');
    }

    const da3MeshUri = `${scanDir}/mesh_da3${meshTag}.bin`;
    await new File(da3MeshUri).write(meshBytes);

    const neededKfIndices = new Set();
    const neededGeoIndices = new Set();
    let needsHoleFill = false;
    for (const kf of result.manifest.keyframes) {
      if (Number.isInteger(kf.rawKfIndex) && kf.rawKfIndex >= 0) {
        neededKfIndices.add(kf.rawKfIndex);
      } else if (Number.isInteger(kf.rawGeoIndex) && kf.rawGeoIndex >= 0) {
        neededGeoIndices.add(kf.rawGeoIndex);
      } else if (kf.textureFile === 'hole_fill.jpg') {
        needsHoleFill = true;
      }
    }

    const localKfUris = new Map();
    if (neededKfIndices.size > 0 && room.scanMesh.rawCaptureUri) {
      const rawBytes = await new File(room.scanMesh.rawCaptureUri).bytes();
      const extracted = extractJpegsFromSCR1(rawBytes, neededKfIndices);
      for (const [kfIdx, jpegBytes] of extracted.entries()) {
        const texUri = `${scanDir}/da3_kf_${kfIdx}.jpg`;
        await new File(texUri).write(jpegBytes);
        localKfUris.set(kfIdx, texUri);
      }
    }

    // Fill-in textures from the extra shape photos (raw_geo.scraw, same container)
    const localGeoUris = new Map();
    if (neededGeoIndices.size > 0 && room.scanMesh.rawGeoUri) {
      try {
        const geoBytes = await new File(room.scanMesh.rawGeoUri).bytes();
        const extracted = extractJpegsFromSCR1(geoBytes, neededGeoIndices);
        for (const [geoIdx, jpegBytes] of extracted.entries()) {
          const texUri = `${scanDir}/da3_geo_${geoIdx}.jpg`;
          await new File(texUri).write(jpegBytes);
          localGeoUris.set(geoIdx, texUri);
        }
      } catch {
        // Without the file those few surfaces fall back to the plain fill below
      }
    }

    let holeFillUri = '';
    const missingGeo = [...neededGeoIndices].some(i => !localGeoUris.has(i));
    if (needsHoleFill || missingGeo) {
      holeFillUri = `${scanDir}/da3_hole_fill.jpg`;
      await new File(holeFillUri).write(base64ToUint8Array(HOLE_FILL_JPEG_B64));
    }

    const mappedKeyframes = result.manifest.keyframes
      .map(kf => {
        const textureUri = Number.isInteger(kf.rawKfIndex) && kf.rawKfIndex >= 0
          ? localKfUris.get(kf.rawKfIndex)
          : Number.isInteger(kf.rawGeoIndex) && kf.rawGeoIndex >= 0
            ? localGeoUris.get(kf.rawGeoIndex) || holeFillUri
            : holeFillUri;
        if (!textureUri) return null;
        return {
          id: kf.id,
          textureUri,
          width: kf.width,
          height: kf.height,
          vertexOffset: kf.vertexOffset,
          vertexCount: kf.vertexCount,
          indexOffset: kf.indexOffset,
          indexCount: kf.indexCount,
          colorGain: Array.isArray(kf.colorGain) ? kf.colorGain : [1, 1, 1]
        };
      })
      .filter(Boolean);

    if (!mappedKeyframes.length) {
      throw new Error('No keyframe textures resolved for DA3 mesh.');
    }

    // Filled walls, floor and ceiling for behind the scan; without them the app keeps its plain backing
    let filledSurfaces;
    const filled = result.manifest.filledSurfaces;
    if (filled?.folder && Array.isArray(filled.planes) && filled.planes.length) {
      filledSurfaces = await downloadFilledSurfaces(filled.folder, filled.planes, scanDir).catch(() => undefined);
    }

    const enhancedManifest = {
      version: result.manifest.version || 2,
      meshUri: da3MeshUri,
      triangleCount: result.manifest.triangleCount,
      vertexCount: result.manifest.vertexCount,
      wallBaseColors: result.manifest.wallBaseColors || room.scanMesh.wallBaseColors || [],
      keyframes: mappedKeyframes,
      cloudEnhanced: true,
      cloudScanId: scanId,
      ...(filledSurfaces ? { filledSurfaces } : {}),
      // Walls and ceiling as the cloud mesh shows them; the store applies them to the room, then drops this
      ...(result.manifest.roomFit ? { roomFit: result.manifest.roomFit } : {}),
      cloudModel: result.manifest.cloudModel || 'DA3NESTED-GIANT-LARGE-1.1',
      rawCaptureUri: room.scanMesh.rawCaptureUri,
      rawCaptureBytes: room.scanMesh.rawCaptureBytes,
      rawKeyframeCount: room.scanMesh.rawKeyframeCount,
      ...(room.scanMesh.rawGeoUri ? {
        rawGeoUri: room.scanMesh.rawGeoUri,
        rawGeoBytes: room.scanMesh.rawGeoBytes,
        rawGeoCount: room.scanMesh.rawGeoCount
      } : {})
    };

    onEnhanced?.(enhancedManifest);
    // Made by separate cloud jobs a minute or more later: picked up when ready, the room shows meanwhile
    let latestManifest = enhancedManifest;
    if (filled?.folder && filled.pending && !filledSurfaces) {
      void waitForFilledSurfaces(filled.folder, scanDir).then(found => {
        if (!found) return;
        latestManifest = { ...latestManifest, filledSurfaces: found };
        onEnhanced?.(latestManifest);
      });
    }
    // Photo outlines let the room cut pieces the shape split merged (a chair pushed under a desk)
    const outlines = result.manifest.photoLabels;
    const stage2 = result.manifest.stage2;
    let stage2In = false;
    const waits = [];
    if (outlines?.path && scanDir) {
      waits.push(waitForPhotoLabels(outlines.path, scanDir, Number(outlines.since) || 0, () => stage2In).then(uri => {
        if (!uri) return;
        latestManifest = { ...latestManifest, photoLabelsUri: uri };
        onEnhanced?.(latestManifest);
      }));
    }
    // Second stage: hole and spot patches, simplified pieces (and evened colours)
    if (stage2?.folder && scanDir) {
      waits.push(waitForStage2(stage2.folder, scanDir, Number(stage2.since) || 0).then(found => {
        stage2In = true;
        if (!found) return;
        // (the evened-colour mesh has the same triangles: the pieces keep the source they were cut from)
        latestManifest = { ...latestManifest, ...found, segmentMeshUri: latestManifest.segmentMeshUri || latestManifest.meshUri, stage2Done: true };
        onEnhanced?.(latestManifest);
      }));
    }
    // A new scan stays 'enhancing' until they are in, so it is first shown finished. If the second stage fails or takes
    // too long the room is shown as it is, and what still comes is swapped in.
    let settled = false;
    const all = Promise.all(waits).catch(() => {}).then(() => {
      settled = true;
      if (cloudSyncState.scanId === scanId) emitCloudSyncState({ unfinishedUri: '' });
    });
    if (!finishedResult && stage2?.folder && waits.length) {
      if (cloudSyncState.scanId === scanId && cloudSyncState.phase === 'finish') emitCloudSyncState(phasePatch('outlines', { workerProgress: true }));
      await Promise.race([all, finalWaitOver(() => settled || stage2Failed)]);
    }
    stopWatching();
    if (cloudSyncState.scanId !== scanId) return latestManifest; // another scan is under way: its progress stays
    emitCloudSyncState({
      status: 'enhanced',
      scanId,
      bundlePath,
      error: '',
      ...phasePatch('done')
    });
    return latestManifest;
  } catch (err) {
    stopWatching();
    const message = err instanceof Error ? err.message : 'Cloud DA3 enhancement failed.';
    emitCloudSyncState({
      status: 'enhance_error',
      scanId,
      bundlePath,
      error: message,
      unfinishedUri: ''
    });
    return null;
  }
}

/**
 * A scan whose cloud result finished while the app was closed (phone off, app quit while waiting): finds its upload
 * (by the saved cloud id, or else the newest upload of exactly the same capture size) and, when the cloud mesh is
 * there, applies it as if the app had waited. Does nothing for a scan already enhanced or never uploaded.
 */
export async function pickUpFinishedCloudResult(room, onEnhanced) {
  const sm = room?.scanMesh;
  if (Platform.OS === 'web' || !sm?.rawCaptureUri || !sm.meshUri || sm.cloudEnhanced) return null;
  const headers = { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}` };
  try {
    const scanId = await findCloudScanId(sm);
    if (!scanId) return null;
    const mresp = await fetch(`${SUPABASE_URL}/storage/v1/object/scan-captures/${scanId}/manifest_da3.json`, { headers });
    if (!mresp.ok) return null;
    const manifest = await mresp.json();
    if (!Array.isArray(manifest?.keyframes)) return null;
    return enhanceScanWithCloudDA3({
      scanId,
      bundlePath: `${scanId}/raw_scan.scraw`,
      room,
      onEnhanced,
      finishedResult: { ok: true, meshPath: `${scanId}/mesh_da3.bin`, manifest }
    });
  } catch {
    return null;
  }
}

/** Test builds only. Runs beside DA3 and never changes the sync state, so a failure cannot affect the scan. */
async function uploadDebugRecording(recording, objectPath) {
  try {
    const bytes = await new File(recording.uri).bytes();
    if (bytes.byteLength > 0 && bytes.byteLength <= MAX_UPLOAD_BYTES) {
      await uploadStorageBinary(objectPath, bytes);
    }
  } catch (err) {
    console.warn('Debug recording upload skipped:', err instanceof Error ? err.message : err);
  }
}

// ---- Shape photos sent while the scan goes on ----
// The phone saves a shape photo every second or so; each goes up as soon as it is saved ({scanId}/geo_parts/<file>),
// so at Finish only the bundle's header is left to send (raw_geo_index.json; the cloud puts the bundle together).
const LIVE_GEO_POLL_MS = 4000;
let liveGeo = null;

/**
 * Starts sending the scan's shape photos while it runs. `listFiles` gives the photos saved so far
 * ([{ uri, file, bytes }]); an app build whose scanner cannot list them simply sends them all at Finish.
 */
export function startLiveGeoUpload(listFiles) {
  stopLiveGeoUpload();
  if (Platform.OS === 'web' || typeof listFiles !== 'function') return;
  const session = { scanId: randomUuid(), uploaded: new Set(), stopped: false, busy: null };
  liveGeo = session;
  const tick = async () => {
    let files = [];
    try {
      files = (await listFiles()) || [];
    } catch {
      files = [];
    }
    for (const f of files) {
      if (session.stopped) return;
      if (!f?.file || !f?.uri || session.uploaded.has(f.file)) continue;
      try {
        await uploadStorageBinary(`${session.scanId}/geo_parts/${f.file}`, await new File(f.uri).bytes());
        session.uploaded.add(f.file);
      } catch {
        return; // offline for now: tried again next time
      }
    }
  };
  void (async () => {
    while (!session.stopped) {
      session.busy = tick();
      await session.busy;
      await new Promise(resolve => setTimeout(resolve, LIVE_GEO_POLL_MS));
    }
  })();
}

/** Stops the polling (the photos already sent stay). Keeps the session for the upload at Finish unless `discard`. */
export function stopLiveGeoUpload(discard = true) {
  if (!liveGeo) return;
  liveGeo.stopped = true;
  if (discard) liveGeo = null;
}

/**
 * The shape photos of a finished scan, sent the quick way: the photos the live session has not sent yet, then the
 * bundle's header naming each photo's file. False when that cannot be done (an older scanner build): send the bundle.
 */
async function sendGeoByParts(session, geoBytes) {
  const view = new DataView(geoBytes.buffer, geoBytes.byteOffset, geoBytes.byteLength);
  if (geoBytes.byteLength < 12 || view.getUint32(0, true) !== 0x53435231) return false;
  const headerLen = view.getUint32(8, true);
  const header = JSON.parse(new TextDecoder().decode(geoBytes.subarray(12, 12 + headerLen)));
  const kfs = Array.isArray(header?.keyframes) ? header.keyframes : [];
  if (!kfs.length || !kfs.every(k => typeof k.file === 'string' && /^[\w.-]+$/.test(k.file))) return false;
  await session.busy?.catch(() => {});
  // most still unsent (offline during the scan): one bundle goes up quicker than many small files
  if (kfs.filter(k => session.uploaded.has(k.file)).length < kfs.length * 0.6) return false;
  const base = 12 + headerLen;
  for (const k of kfs) {
    if (session.uploaded.has(k.file)) continue;
    await uploadStorageBinary(`${session.scanId}/geo_parts/${k.file}`, geoBytes.subarray(base + k.jpegOffset, base + k.jpegOffset + k.jpegLength));
    session.uploaded.add(k.file);
  }
  await uploadStorageBinary(`${session.scanId}/raw_geo_index.json`, new TextEncoder().encode(JSON.stringify(header)));
  return true;
}

/** Asks the cloud worker to start its depth runners now (fire and forget; an older worker without it just says 404). */
function warmCloudRunners() {
  if (!DA3_CLOUD_URL || !DA3_CLOUD_URL.includes('enhance-scan')) return;
  void fetch(DA3_CLOUD_URL.replace('enhance-scan', 'warm-runners'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}'
  }).catch(() => {});
}

/**
 * Automatically uploads a completed ARKit raw scan capture bundle (`raw_scan.scraw`)
 * and compiled `mesh.bin` + metadata to Supabase so scans can be re-reconstructed
 * and visually debugged offline on desktop, and optionally upgraded via Cloud DA3.
 */
export async function uploadRawScanCapture(room, options = {}) {
  if (Platform.OS === 'web' || !room?.scanMesh?.rawCaptureUri) {
    return null;
  }

  // The shape photos already sent while scanning went up under this scan's id
  const live = liveGeo;
  stopLiveGeoUpload(false);
  liveGeo = null;
  const scanId = live?.scanId || randomUuid();
  const bundlePath = `${scanId}/raw_scan.scraw`;
  emitCloudSyncState({
    status: 'uploading',
    scanId,
    bundlePath,
    bundleBytes: Number(room.scanMesh.rawCaptureBytes) || 0,
    // Shape photos: they add upload bytes, DA3 runs and mesh time, so the bar weighs its steps by them
    geoPhotoCount: Number(room.scanMesh.rawGeoCount) || 0,
    keyframeCount: Number(room.scanMesh.rawKeyframeCount) || 0,
    error: '',
    unfinishedUri: room.scanMesh.rawCaptureUri,
    ...phasePatch('upload', { workerProgress: false })
  });

  // The cloud loads its depth model while the photos go up, so depth starts as soon as they are there
  warmCloudRunners();

  try {
    const rawFile = new File(room.scanMesh.rawCaptureUri);
    const rawBytes = await rawFile.bytes();
    if (!rawBytes || rawBytes.byteLength === 0) {
      throw new Error('Raw scan bundle is empty.');
    }
    if (rawBytes.byteLength > MAX_UPLOAD_BYTES) {
      throw new Error('Raw scan bundle exceeds 50 MB upload cap.');
    }

    const bundleObjPath = `${scanId}/raw_scan.scraw`;
    await uploadStorageBinary(bundleObjPath, rawBytes);

    // The extra shape photos go beside it; the worker looks for `${scanId}/raw_geo.scraw` and does without
    let geoBytesLen = 0;
    if (room.scanMesh.rawGeoUri) {
      try {
        const geoBytes = await new File(room.scanMesh.rawGeoUri).bytes();
        if (geoBytes && geoBytes.byteLength > 0 && geoBytes.byteLength <= MAX_UPLOAD_BYTES) {
          const byParts = live ? await sendGeoByParts(live, geoBytes).catch(() => false) : false;
          if (!byParts) await uploadStorageBinary(`${scanId}/raw_geo.scraw`, geoBytes);
          geoBytesLen = geoBytes.byteLength;
        }
      } catch {
        // The scan works without them
      }
    }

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

    const debugRecording = SCAN_DEBUG_RECORDING ? room.scanMetadata?.debugRecording : null;
    const debugRecordingPath = `${scanId}/debug_screen.mp4`;

    const payload = {
      id: scanId,
      room_name: String(room.name || 'ARKit Scanned Room').slice(0, 100),
      device_label: String(room.scanMetadata?.deviceInfo || 'iPhone ARKit').slice(0, 80),
      keyframe_count: Number(room.scanMesh.rawKeyframeCount || room.scanMesh.keyframes?.length || 0),
      floor_area_m2: Math.round(floorArea * 100) / 100,
      ceiling_height_m: Math.round((Number(room.ceilingHeight) || 2.6) * 1000) / 1000,
      bundle_path: bundleObjPath,
      bundle_bytes: rawBytes.byteLength,
      mesh_path: meshPath,
      mesh_bytes: meshBytesLen,
      metadata: {
        ...(geoBytesLen > 0 ? { geometryPhotos: { path: `${scanId}/raw_geo.scraw`, bytes: geoBytesLen, count: Number(room.scanMesh.rawGeoCount) || 0 } } : {}),
        floorPolygon: Array.isArray(room.floorPolygon) ? room.floorPolygon : [],
        scanMetadata: room.scanMetadata || {},
        scanMesh: buildCompactManifest(room),
        ...(debugRecording ? {
          debugRecording: {
            path: debugRecordingPath,
            bytes: debugRecording.bytes,
            durationSec: debugRecording.durationSec,
            startT: debugRecording.startT
          }
        } : {})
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
      bundlePath: bundleObjPath,
      bundleBytes: rawBytes.byteLength,
      error: ''
    });

    if (debugRecording) {
      void uploadDebugRecording(debugRecording, debugRecordingPath);
    }

    if (DA3_CLOUD_URL) {
      await enhanceScanWithCloudDA3({
        scanId,
        bundlePath: bundleObjPath,
        room,
        onEnhanced: options?.onEnhanced
      });
    }

    return {
      scanId,
      bundleBytes: rawBytes.byteLength
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Cloud upload failed.';
    emitCloudSyncState({
      status: 'error',
      scanId,
      error: message,
      unfinishedUri: ''
    });
    return null;
  }
}
