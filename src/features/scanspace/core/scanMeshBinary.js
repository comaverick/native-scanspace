export const SCAN_MESH_MAGIC = 0x53434d31;

/**
 * Pure binary parser for ScanMeshBuilder's little-endian `SCM1` mesh.bin format.
 * Layout:
 *   Header (16 bytes): [magic: u32, version: u32, totalVerts: u32, totalIndices: u32]
 *   Vertex buffer (totalVerts * 8 * f32): [rx, ry, rz, u, v, paintMask, wallIdx, wallLuma]
 *   Index buffer (totalIndices * u16)
 */
export function parseScanMeshBinary(bytes, manifest) {
  let u8;
  if (bytes instanceof Uint8Array) {
    u8 = bytes;
  } else if (bytes instanceof ArrayBuffer) {
    u8 = new Uint8Array(bytes);
  } else if (ArrayBuffer.isView(bytes)) {
    u8 = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  } else {
    throw new Error('Expected binary Uint8Array or ArrayBuffer for scan mesh.');
  }

  if (u8.byteLength < 16) {
    throw new Error('Scan mesh binary is truncated.');
  }

  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== SCAN_MESH_MAGIC) {
    throw new Error(`Invalid scan mesh magic: 0x${magic.toString(16)}`);
  }

  const version = view.getUint32(4, true);
  if (version !== 1) {
    throw new Error(`Unsupported scan mesh binary version: ${version}`);
  }

  const totalVerts = view.getUint32(8, true);
  const totalIndices = view.getUint32(12, true);
  const vertSectionBytes = totalVerts * 8 * 4;
  const expectedBytes = 16 + vertSectionBytes + totalIndices * 2;
  if (u8.byteLength < expectedBytes) {
    throw new Error(`Scan mesh binary incomplete (${u8.byteLength} < ${expectedBytes}).`);
  }

  const vertBaseByte = 16;
  const idxBaseByte = 16 + vertSectionBytes;
  const keyframes = Array.isArray(manifest?.keyframes) ? manifest.keyframes : [];
  const chunks = [];
  let bandX = 0;
  let bandY = 0;
  let bandZ = 0;
  let bandCount = 0;
  let allX = 0;
  let allY = 0;
  let allZ = 0;
  let allCount = 0;

  for (const kf of keyframes) {
    const vOff = Number(kf.vertexOffset) || 0;
    const vCount = Number(kf.vertexCount) || 0;
    const iOff = Number(kf.indexOffset) || 0;
    const iCount = Number(kf.indexCount) || 0;

    if (vCount < 3 || iCount < 3) continue;
    if (vOff < 0 || vOff + vCount > totalVerts) {
      throw new Error(`Keyframe ${kf.id || ''} vertex range out of bounds.`);
    }
    if (iOff < 0 || iOff + iCount > totalIndices) {
      throw new Error(`Keyframe ${kf.id || ''} index range out of bounds.`);
    }

    const positions = new Float32Array(vCount * 3);
    const uvs = new Float32Array(vCount * 2);
    const paintMasks = new Float32Array(vCount);
    const wallIndices = new Float32Array(vCount);
    const wallLumas = new Float32Array(vCount);
    const indices = new Uint16Array(iCount);

    for (let v = 0; v < vCount; v++) {
      const fByte = vertBaseByte + (vOff + v) * 32;
      const pBase = v * 3;
      const uvBase = v * 2;
      const px = view.getFloat32(fByte, true);
      const py = view.getFloat32(fByte + 4, true);
      const pz = view.getFloat32(fByte + 8, true);
      positions[pBase] = px;
      positions[pBase + 1] = py;
      positions[pBase + 2] = pz;
      uvs[uvBase] = view.getFloat32(fByte + 12, true);
      uvs[uvBase + 1] = view.getFloat32(fByte + 16, true);
      paintMasks[v] = view.getFloat32(fByte + 20, true);
      wallIndices[v] = view.getFloat32(fByte + 24, true);
      wallLumas[v] = view.getFloat32(fByte + 28, true);

      if (Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz)) {
        allX += px;
        allY += py;
        allZ += pz;
        allCount += 1;
        if (py >= 0.25 && py <= 2.4) {
          bandX += px;
          bandY += py;
          bandZ += pz;
          bandCount += 1;
        }
      }
    }

    for (let k = 0; k < iCount; k++) {
      indices[k] = view.getUint16(idxBaseByte + (iOff + k) * 2, true);
    }

    const rawGain = Array.isArray(kf.colorGain) && kf.colorGain.length === 3 ? kf.colorGain : null;
    const colorGain = rawGain && rawGain.every(g => typeof g === 'number' && Number.isFinite(g))
      ? rawGain
      : [1, 1, 1];

    chunks.push({
      id: kf.id,
      textureUri: kf.textureUri,
      width: kf.width,
      height: kf.height,
      colorGain,
      positions,
      uvs,
      paintMasks,
      wallIndices,
      wallLumas,
      indices
    });
  }

  const centroid = bandCount > 0
    ? { x: bandX / bandCount, y: bandY / bandCount, z: bandZ / bandCount }
    : allCount > 0
      ? { x: allX / allCount, y: allY / allCount, z: allZ / allCount }
      : null;

  return {
    totalVerts,
    totalIndices,
    centroid,
    chunks
  };
}
