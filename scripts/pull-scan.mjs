#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SUPABASE_URL =
  process.env.EXPO_PUBLIC_SUPABASE_URL || 'https://mvyikzmpppigubpthipn.supabase.co';

export const SUPABASE_PUBLISHABLE_KEY =
  process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  'sb_publishable_RSPxWy-wgaC8XfRjxJAYPg_FxTB1WJU';

export const SCR1_MAGIC = 0x53435231;

function authHeaders(extra = {}) {
  return {
    apikey: SUPABASE_PUBLISHABLE_KEY,
    Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}`,
    ...extra
  };
}

/**
 * Parses an `SCR1` v1 raw scan capture container produced by `ScanMeshBuilder.writeRawScanBundle`.
 */
export function parseSCR1Bundle(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.byteLength < 12) {
    throw new Error(`SCR1 container truncated (${u8.byteLength} bytes).`);
  }
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== SCR1_MAGIC) {
    throw new Error(`Invalid SCR1 magic: 0x${magic.toString(16)}`);
  }
  const version = view.getUint32(4, true);
  if (version !== 1) {
    throw new Error(`Unsupported SCR1 version: ${version}`);
  }
  const headerLen = view.getUint32(8, true);
  const payloadBase = 12 + headerLen;
  if (payloadBase > u8.byteLength) {
    throw new Error(`SCR1 header exceeds file size (${payloadBase} > ${u8.byteLength}).`);
  }

  const headerJson = Buffer.from(u8.buffer, u8.byteOffset + 12, headerLen).toString('utf8');
  const header = JSON.parse(headerJson);

  function parseFrameEntry(kf, idx, label) {
    let jpegBytes = new Uint8Array(0);
    if (kf.jpegLength > 0) {
      const jStart = payloadBase + kf.jpegOffset;
      const jEnd = jStart + kf.jpegLength;
      if (jStart < payloadBase || jEnd > u8.byteLength) {
        throw new Error(`${label} ${idx} JPEG bounds out of range.`);
      }
      jpegBytes = u8.slice(jStart, jEnd);
    }

    const gStart = payloadBase + kf.gridOffset;
    const gEnd = gStart + kf.gridLength;
    const count = kf.gridCols * kf.gridRows;
    const isDepthOnly22 = kf.gridLength === count * 22;
    const isFull26 = kf.gridLength === count * 26;
    if ((!isDepthOnly22 && !isFull26) || gStart < payloadBase || gEnd > u8.byteLength) {
      throw new Error(`${label} ${idx} grid bounds invalid.`);
    }

    const depths = new Float32Array(count);
    const worldPoints = new Float32Array(count * 3);
    const worldNormals = new Float32Array(count * 3);
    const rgbGrid = new Float32Array(count * 3);
    const uvGrid = isFull26 ? new Float32Array(count * 2) : new Float32Array(0);

    let off = gStart;
    for (let i = 0; i < count; i++) {
      depths[i] = view.getFloat32(off, true);
      off += 4;
    }
    for (let i = 0; i < count * 3; i++) {
      worldPoints[i] = view.getFloat32(off, true);
      off += 4;
    }
    for (let i = 0; i < count * 3; i++) {
      worldNormals[i] = view.getInt8(off) / 127.0;
      off += 1;
    }
    for (let i = 0; i < count * 3; i++) {
      rgbGrid[i] = u8[off] / 255.0;
      off += 1;
    }
    if (isFull26) {
      for (let i = 0; i < count * 2; i++) {
        uvGrid[i] = view.getUint16(off, true) / 65535.0;
        off += 2;
      }
    }

    return {
      index: idx,
      meta: kf,
      jpegBytes,
      depths,
      worldPoints,
      worldNormals,
      rgbGrid,
      uvGrid
    };
  }

  const keyframes = (header.keyframes || []).map((kf, idx) => parseFrameEntry(kf, idx, 'Keyframe'));
  const depthOnlyFrames = (header.depthOnlyFrames || []).map((df, idx) => parseFrameEntry(df, idx, 'DepthOnlyFrame'));

  return {
    header,
    keyframes,
    depthOnlyFrames
  };
}

async function listScans(limit = 20) {
  const url = `${SUPABASE_URL}/rest/v1/scan_captures?select=id,room_name,device_label,keyframe_count,floor_area_m2,ceiling_height_m,bundle_bytes,mesh_bytes,created_at&order=created_at.desc&limit=${limit}`;
  const resp = await fetch(url, {
    headers: authHeaders()
  });
  if (!resp.ok) {
    throw new Error(`Failed to list scans (${resp.status}): ${await resp.text()}`);
  }
  return resp.json();
}

async function fetchScanRow(scanId) {
  const query = scanId
    ? `id=eq.${encodeURIComponent(scanId)}&limit=1`
    : 'order=created_at.desc&limit=1';
  const url = `${SUPABASE_URL}/rest/v1/scan_captures?select=*&${query}`;
  const resp = await fetch(url, {
    headers: authHeaders()
  });
  if (!resp.ok) {
    throw new Error(`Failed to fetch scan metadata (${resp.status}): ${await resp.text()}`);
  }
  const rows = await resp.json();
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error(scanId ? `No scan found with id ${scanId}.` : 'No uploaded scans in database yet.');
  }
  return rows[0];
}

async function downloadStorageObject(objectPath) {
  const url = `${SUPABASE_URL}/storage/v1/object/scan-captures/${objectPath}`;
  const resp = await fetch(url, {
    headers: authHeaders()
  });
  if (!resp.ok) {
    throw new Error(`Failed to download ${objectPath} (${resp.status}): ${await resp.text()}`);
  }
  const buf = await resp.arrayBuffer();
  return new Uint8Array(buf);
}

/** Downloads an object that not every scan has. Returns false when it is missing. */
async function downloadOptional(scanId, fileName, outDir) {
  try {
    const bytes = await downloadStorageObject(`${scanId}/${fileName}`);
    await fs.writeFile(path.join(outDir, fileName), bytes);
    console.log(`Downloaded ${fileName} (${(bytes.byteLength / (1024 * 1024)).toFixed(2)} MB)`);
    return true;
  } catch (err) {
    console.log(`No ${fileName}: ${String(err.message).slice(0, 120)}`);
    return false;
  }
}

// Why a preview cell stayed blue, and why a photo or depth frame was not saved.
const BLUE_REASONS = {
  partBlue: 'small leftovers (under 35% of the square)',
  noCapture: 'no frame saved',
  range: 'too close or too far',
  jump: 'depth jump',
  edge: 'edge too long',
  grazing: 'grazing angle',
  cap: 'triangle limit reached',
  needPhoto: 'light blue: needs a photo',
  needAngle: 'light blue: needs a second angle'
};
const CAPTURE_REASONS = {
  poseSeen: 'view already captured',
  kfSpeed: 'photo: moving too fast',
  kfDup: 'photo: duplicate view',
  kfDense: 'photo: slots full',
  kfCalFail: 'photo: depth calibration failed',
  doSpeed: 'depth: moving too fast',
  doDup: 'depth: duplicate view',
  doCalFail: 'depth: calibration failed'
};

/** Text summary of `captureAudit.coverageTimeline`, or '' for scans made before audit version 2. */
export function summarizeCoverageTimeline(audit) {
  const schema = audit?.coverageTimelineSchema;
  const timeline = audit?.coverageTimeline;
  if (!Array.isArray(schema) || !Array.isArray(timeline) || timeline.length === 0) return '';
  const rows = timeline.map(values => ({
    // Scans made before the light blue step do not have these two
    needPhoto: 0,
    needAngle: 0,
    ...Object.fromEntries(schema.map((name, i) => [name, Number(values[i]) || 0]))
  }));
  const total = key => rows.reduce((sum, row) => sum + row[key], 0);
  const ranked = reasons => Object.entries(reasons)
    .map(([key, label]) => ({ label, count: total(key) }))
    .filter(item => item.count > 0)
    .sort((a, b) => b.count - a.count);
  const blueCount = row => Object.keys(BLUE_REASONS).reduce((sum, key) => sum + row[key], 0);

  const gridCells = total('gridCells');
  const last = rows[rows.length - 1];
  const lines = [
    `Coverage timeline: ${rows.length} rows to ${last.tSec}s, ${last.tris}/${audit.liveTriangleCap} live triangles, ${last.kfs} photos, ${last.depthOnly} depth frames`
  ];
  if (gridCells > 0) {
    lines.push('Why cells stayed blue:');
    for (const { label, count } of ranked(BLUE_REASONS)) {
      lines.push(`  ${((count / gridCells) * 100).toFixed(1).padStart(5)}%  ${label}`);
    }
  }
  const captureReasons = ranked(CAPTURE_REASONS);
  if (captureReasons.length) {
    lines.push('Why frames were not saved:');
    for (const { label, count } of captureReasons) lines.push(`  ${String(count).padStart(5)}x  ${label}`);
  }
  const worst = rows
    .filter(row => row.gridCells > 0)
    .map(row => ({ row, pct: (blueCount(row) / row.gridCells) * 100 }))
    .sort((a, b) => b.pct - a.pct)
    .slice(0, 5);
  if (worst.length) {
    lines.push('Seconds with the most blue in view:');
    for (const { row, pct } of worst) {
      const top = Object.keys(BLUE_REASONS).reduce((best, key) => (row[key] > row[best] ? key : best));
      const error = row.calLast >= 0 ? `${(row.calLast * 100).toFixed(1)}%` : 'none';
      lines.push(`  ${row.tSec.toFixed(1).padStart(6)}s  ${pct.toFixed(0).padStart(3)}% blue, mostly ${BLUE_REASONS[top]}, depth error ${error}`);
    }
  }
  return lines.join('\n');
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--list')) {
    const rows = await listScans(20);
    if (!rows.length) {
      console.log('No uploaded scans found in Supabase.');
      return;
    }
    console.table(
      rows.map(r => ({
        id: r.id,
        room: r.room_name,
        area_m2: r.floor_area_m2,
        ceil_m: r.ceiling_height_m,
        keyframes: r.keyframe_count,
        raw_MB: (Number(r.bundle_bytes || 0) / (1024 * 1024)).toFixed(2),
        created_at: r.created_at
      }))
    );
    return;
  }

  const targetId = args.find(a => !a.startsWith('-')) || '';
  const row = await fetchScanRow(targetId);
  const outDir = path.resolve(process.cwd(), '.scan-debug', row.id);
  await fs.mkdir(outDir, { recursive: true });

  console.log(`Downloading ${row.room_name} (${row.id})...`);
  const rawBytes = await downloadStorageObject(row.bundle_path);
  await fs.writeFile(path.join(outDir, 'raw_scan.scraw'), rawBytes);

  if (row.mesh_path) {
    try {
      const meshBytes = await downloadStorageObject(row.mesh_path);
      await fs.writeFile(path.join(outDir, 'mesh.bin'), meshBytes);
    } catch (err) {
      console.warn(`Optional mesh.bin download skipped: ${err.message}`);
    }
  }

  await downloadOptional(row.id, 'mesh_da3.bin', outDir);
  const recording = row.metadata?.debugRecording;
  if (await downloadOptional(row.id, 'debug_screen.mp4', outDir) && recording) {
    console.log(`debug_screen.mp4 starts at ${recording.startT}s on the captureAudit clock`);
  }

  const parsed = parseSCR1Bundle(rawBytes);
  await fs.writeFile(path.join(outDir, 'header.json'), JSON.stringify(parsed.header, null, 2));

  for (const kf of parsed.keyframes) {
    await fs.writeFile(path.join(outDir, `kf_${kf.index}.jpg`), kf.jpegBytes);
  }

  // Extra shape photos: the cloud mesh can take fill-in textures from them (geo_N.jpg, as the manifest names them)
  if (await downloadOptional(row.id, 'raw_geo.scraw', outDir)) {
    const geo = await fs.readFile(path.join(outDir, 'raw_geo.scraw'));
    const headerLen = geo.readUInt32LE(8);
    const geoHeader = JSON.parse(geo.subarray(12, 12 + headerLen).toString('utf8'));
    const base = 12 + headerLen;
    for (const [i, g] of (geoHeader.keyframes || []).entries()) {
      if (g.jpegLength > 0) await fs.writeFile(path.join(outDir, `geo_${i}.jpg`), geo.subarray(base + g.jpegOffset, base + g.jpegOffset + g.jpegLength));
    }
  }

  const previewMeta = {
    id: row.id,
    room_name: row.room_name,
    device_label: row.device_label,
    floor_area_m2: row.floor_area_m2,
    ceiling_height_m: row.ceiling_height_m,
    keyframe_count: parsed.keyframes.length,
    created_at: row.created_at,
    metadata: row.metadata
  };
  await fs.writeFile(path.join(outDir, 'room-preview.json'), JSON.stringify(previewMeta, null, 2));

  const build = row.metadata?.scanMetadata?.appBuild;
  if (build) console.log(`App build: ${build.version} (${build.buildNumber || 'no build number'}) commit ${build.commit}`);

  const coverageSummary = summarizeCoverageTimeline(row.metadata?.scanMetadata?.captureAudit);
  if (coverageSummary) console.log(coverageSummary);

  console.log(`Extracted ${parsed.keyframes.length} keyframes to ${outDir}`);
  console.log(`Preview locally with: node scripts/preview-scan.mjs ${row.id}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
