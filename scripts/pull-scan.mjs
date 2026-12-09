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

  const parsed = parseSCR1Bundle(rawBytes);
  await fs.writeFile(path.join(outDir, 'header.json'), JSON.stringify(parsed.header, null, 2));

  for (const kf of parsed.keyframes) {
    await fs.writeFile(path.join(outDir, `kf_${kf.index}.jpg`), kf.jpegBytes);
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

  console.log(`Extracted ${parsed.keyframes.length} keyframes to ${outDir}`);
  console.log(`Preview locally with: node scripts/preview-scan.mjs ${row.id}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
