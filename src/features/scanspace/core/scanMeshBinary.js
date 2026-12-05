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
      positions[pBase] = view.getFloat32(fByte, true);
      positions[pBase + 1] = view.getFloat32(fByte + 4, true);
      positions[pBase + 2] = view.getFloat32(fByte + 8, true);
      uvs[uvBase] = view.getFloat32(fByte + 12, true);
      uvs[uvBase + 1] = view.getFloat32(fByte + 16, true);
      paintMasks[v] = view.getFloat32(fByte + 20, true);
      wallIndices[v] = view.getFloat32(fByte + 24, true);
      wallLumas[v] = view.getFloat32(fByte + 28, true);
    }

    for (let k = 0; k < iCount; k++) {
      indices[k] = view.getUint16(idxBaseByte + (iOff + k) * 2, true);
    }

    chunks.push({
      id: kf.id,
      textureUri: kf.textureUri,
      width: kf.width,
      height: kf.height,
      positions,
      uvs,
      paintMasks,
      wallIndices,
      wallLumas,
      indices
    });
  }

  return {
    totalVerts,
    totalIndices,
    chunks
  };
}
