import { File } from 'expo-file-system';
import { Platform } from 'react-native';
import * as THREE from 'three';
import { parseScanMeshBinary } from './scanMeshBinary';
import { trimCeilingFringe, trimScanShards } from './scanObjects';
import { loadStage2Assets } from './stage2Assets';

// Hole-filled walls/floor are paused: they repainted whole walls unlike the scan. The data still arrives; flip to show it.
const SHOW_FILLED_SURFACES = false;
// Smaller copies of each scan photo for surfaces seen from afar, so they stop looking grainy. Costs about a third
// more texture memory (65 photos: ~400 MB -> ~540 MB); set false if a phone runs short.
const SCAN_TEXTURE_MIPMAPS = true;

export { parseScanMeshBinary, SCAN_MESH_MAGIC } from './scanMeshBinary';

function loadKeyframeTexture(textureUri, width, height) {
  if (Platform.OS === 'web') {
    return new Promise(resolve => {
      new THREE.TextureLoader().load(
        textureUri,
        tex => {
          tex.colorSpace = THREE.NoColorSpace;
          tex.flipY = false;
          tex.generateMipmaps = SCAN_TEXTURE_MIPMAPS;
          tex.minFilter = SCAN_TEXTURE_MIPMAPS ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
          tex.magFilter = THREE.LinearFilter;
          tex.wrapS = THREE.ClampToEdgeWrapping;
          tex.wrapT = THREE.ClampToEdgeWrapping;
          tex.needsUpdate = true;
          resolve(tex);
        },
        undefined,
        () => resolve(null)
      );
    });
  }

  const tex = new THREE.Texture({
    localUri: textureUri,
    width: width || 392,
    height: height || 392
  });
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = false;
  tex.generateMipmaps = SCAN_TEXTURE_MIPMAPS;
  tex.minFilter = SCAN_TEXTURE_MIPMAPS ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return Promise.resolve(tex);
}

/**
 * Loads binary `mesh.bin` geometry & per-keyframe JPEG textures from local disk.
 * Returns null gracefully if local scan files were cleaned up or unavailable.
 */
export async function loadScanMeshAssets(manifest) {
  if (!manifest?.meshUri || !Array.isArray(manifest?.keyframes) || manifest.keyframes.length === 0) {
    return null;
  }

  try {
    let bytes;
    if (Platform.OS === 'web') {
      const resp = await fetch(manifest.meshUri);
      if (!resp.ok) return null;
      bytes = await resp.arrayBuffer();
    } else {
      const file = new File(manifest.meshUri);
      bytes = await file.bytes();
    }

    const parsed = parseScanMeshBinary(bytes, manifest);
    if (!parsed.chunks.length) return null;
    // The cloud mesh's torn fringe along holes and its loose bits; before pieces are found, which number triangles
    if (manifest.cloudEnhanced) trimScanShards(parsed.chunks);

    // Filled walls, floor and ceiling from the cloud stand behind the scan; its saw-tooth under the ceiling can go
    const planes = SHOW_FILLED_SURFACES && Array.isArray(manifest.filledSurfaces?.planes) ? manifest.filledSurfaces.planes : [];
    const filledSurfaces = [];
    for (const p of planes) {
      if (!p?.textureUri) continue;
      const texture = await loadKeyframeTexture(p.textureUri, Math.round(p.w * 200), Math.round(p.h * 200));
      if (texture) filledSurfaces.push({ ...p, texture });
    }
    const wallPlane = filledSurfaces.find(p => p.kind === 'wall');
    if (wallPlane) trimCeilingFringe(parsed.chunks, wallPlane.h);

    const loadedChunks = [];
    for (const chunk of parsed.chunks) {
      const texture = await loadKeyframeTexture(chunk.textureUri, chunk.width, chunk.height);
      if (!texture) continue;
      loadedChunks.push({
        ...chunk,
        texture
      });
    }

    if (!loadedChunks.length) return null;
    // The cloud's second stage, once it has arrived: hole and spot patches, simplified pieces
    const stage2 = manifest.cloudEnhanced ? await loadStage2Assets(manifest).catch(() => null) : null;

    return {
      totalVerts: parsed.totalVerts,
      totalIndices: parsed.totalIndices,
      centroid: parsed.centroid,
      chunks: loadedChunks,
      filledSurfaces,
      stage2,
      dispose() {
        stage2?.dispose();
        for (const c of loadedChunks) {
          c.texture?.dispose();
        }
        for (const p of filledSurfaces) p.texture?.dispose();
      }
    };
  } catch {
    return null;
  }
}
