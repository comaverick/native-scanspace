import { File } from 'expo-file-system';
import { Platform } from 'react-native';
import * as THREE from 'three';
import { parseScanMeshBinary } from './scanMeshBinary';
import { inSlices, trimCeilingFringe, trimScanShardsSteps } from './scanObjects';
import { loadStage2Assets } from './stage2Assets';
import { readPackedSplats } from '../components/scanSplats';
import { storageGet, storageRemove, storageSet } from '@/lib/storage';

// Hole-filled walls/floor are paused: they repainted whole walls unlike the scan. The data still arrives; flip to show it.
const SHOW_FILLED_SURFACES = false;
// Smaller copies of each scan photo for surfaces seen from afar, so they stop looking grainy. Costs about a third
// more texture memory (65 photos: ~400 MB -> ~540 MB); set false if a phone runs short.
const SCAN_TEXTURE_MIPMAPS = true;

// The small extra photos (756 x 1008, some 200 a room, a few triangles each) go without: ~600 MB would become ~800
const MIPMAP_MIN_PIXELS = 1e6;
// A whole cloud room needed ~1.1 GB of textures; the viewer now cuts each photo to the part it uses (~280 MB). Kept as a
// safety: a phone that twice did not get through its first seconds with one (the app was closed for memory) loads it
// light from then on: the extra photos' parts in one plain colour. (v2: rooms marked before the cut get a fresh try)
const UNFINISHED_KEY = 'scanspace.mesh-loads-unfinished-v2:';
const SETTLED_MS = 20000;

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
  const mipmaps = SCAN_TEXTURE_MIPMAPS && (width || 0) * (height || 0) >= MIPMAP_MIN_PIXELS;
  tex.generateMipmaps = mipmaps;
  tex.minFilter = mipmaps ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return Promise.resolve(tex);
}

/** The crisp furniture (crisp.bin), or null: the pieces then stand as their solid models. */
export async function loadCrisp(uri) {
  try {
    if (Platform.OS === 'web') {
      const resp = await fetch(uri);
      return resp.ok ? readPackedSplats(new Uint8Array(await resp.arrayBuffer())) : null;
    }
    return readPackedSplats(await new File(uri).bytes());
  } catch {
    return null;
  }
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
    if (manifest.cloudEnhanced) await inSlices(trimScanShardsSteps(parsed.chunks));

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

    let light = null;
    const unfinishedKey = `${UNFINISHED_KEY}${manifest.meshUri}`;
    let settled = null;
    if (Platform.OS !== 'web' && manifest.cloudEnhanced && parsed.chunks.length > 80) {
      const unfinished = Number(await storageGet(unfinishedKey)) || 0;
      if (unfinished >= 2) {
        light = new THREE.DataTexture(new Uint8Array([150, 150, 150, 255]), 1, 1);
        light.needsUpdate = true;
      } else {
        await storageSet(unfinishedKey, String(unfinished + 1));
        settled = setTimeout(() => void storageRemove(unfinishedKey), SETTLED_MS);
      }
    }

    const loadedChunks = [];
    for (const chunk of parsed.chunks) {
      const small = chunk.width * chunk.height < MIPMAP_MIN_PIXELS;
      const texture = light && small ? light : await loadKeyframeTexture(chunk.textureUri, chunk.width, chunk.height);
      if (!texture) continue;
      loadedChunks.push({
        ...chunk,
        texture
      });
    }

    if (!loadedChunks.length) return null;
    // The cloud's second stage, once it has arrived: hole and spot patches, simplified pieces
    const stage2 = manifest.cloudEnhanced ? await loadStage2Assets(manifest).catch(() => null) : null;
    // (a phone short of memory goes without)
    const crisp = manifest.cloudEnhanced && manifest.crispUri && !light ? await loadCrisp(manifest.crispUri) : null;

    return {
      totalVerts: parsed.totalVerts,
      totalIndices: parsed.totalIndices,
      centroid: parsed.centroid,
      chunks: loadedChunks,
      filledSurfaces,
      stage2,
      crisp,
      crispUri: manifest.crispUri || '', // (the one that was asked for)
      spare: !light, // (enough memory for it)
      crispLayer: undefined, // (made by the room view, which has the renderer)
      dispose() {
        // (left the room before it settled, the app still alive: not a failed load)
        if (settled) {
          clearTimeout(settled);
          void storageRemove(unfinishedKey);
        }
        stage2?.dispose();
        this.crispLayer?.dispose();
        for (const c of loadedChunks) {
          // (a photo cut down on the GPU lives in its render target)
          if (c.renderTarget) c.renderTarget.dispose();
          else c.texture?.dispose();
        }
        for (const p of filledSurfaces) p.texture?.dispose();
      }
    };
  } catch {
    return null;
  }
}
