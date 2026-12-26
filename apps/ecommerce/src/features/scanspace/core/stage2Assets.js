import { File } from 'expo-file-system';
import { Platform } from 'react-native';
import * as THREE from 'three';
import { parseGlb } from './glbLite';

/**
 * The cloud's second-stage files, made ready to draw: the patches for the scan's holes and for the spots moved pieces
 * leave (one flat textured mesh each, named "hole__<surface>__<n>" or "piece__<piece id>__<surface>"), and a
 * simplified closed model of each piece, in the piece's own frame at true size.
 */

/** Width and height of a JPEG, from its frame header (no decoding). */
function jpegSize(bytes) {
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    const len = (bytes[at + 2] << 8) | bytes[at + 3];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: (bytes[at + 5] << 8) | bytes[at + 6], width: (bytes[at + 7] << 8) | bytes[at + 8] };
    }
    at += 2 + len;
  }
  return null;
}

/** A texture of a JPEG held in a .glb: written beside it once (native textures load from files), flipY off like glTF. */
async function jpegTexture(glbUri, n, bytes) {
  const size = jpegSize(bytes) || { width: 256, height: 256 };
  let tex;
  if (Platform.OS === 'web') {
    const url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
    tex = await new Promise(resolve => new THREE.TextureLoader().load(url, resolve, undefined, () => resolve(null)));
    if (!tex) return null;
  } else {
    const uri = `${glbUri.replace(/\.glb$/, '')}_img${n}.jpg`;
    const file = new File(uri);
    if (!file.exists) await file.write(bytes);
    tex = new THREE.Texture({ localUri: uri, width: size.width, height: size.height });
  }
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = false;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

async function readBytes(uri) {
  if (Platform.OS === 'web') {
    const resp = await fetch(uri);
    return new Uint8Array(await resp.arrayBuffer());
  }
  return new File(uri).bytes();
}

function geometryOf(prim) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(prim.position, 3));
  if (prim.uv) geo.setAttribute('uv', new THREE.BufferAttribute(prim.uv, 2));
  if (prim.color) geo.setAttribute('color', new THREE.BufferAttribute(prim.color, 4, true));
  geo.setIndex(new THREE.BufferAttribute(prim.index, 1));
  return geo;
}

/** Each mesh of a .glb as { name, geometry, texture } (texture null for vertex colours). */
async function loadGlbParts(uri) {
  const glb = parseGlb(await readBytes(uri));
  const textures = [];
  for (let n = 0; n < glb.images.length; n++) textures.push(await jpegTexture(uri, n, glb.images[n]));
  const parts = [];
  for (const node of glb.nodes) {
    for (const prim of node.primitives) {
      parts.push({ name: node.name, geometry: geometryOf(prim), texture: prim.image >= 0 ? textures[prim.image] : null });
    }
  }
  return { parts, textures, extras: glb.extras };
}

/** The flat ceiling and walls: { nodes, planes, picture, mask, ... } (cloud/holefill/flat_surfaces.py says what is in it). */
async function loadFlatSheets(uri) {
  const { nodes, images, extras } = parseGlb(await readBytes(uri));
  const picture = await jpegTexture(uri, 0, images[0]);
  const mask = await jpegTexture(uri, 1, images[1]);
  if (!picture || !mask || !extras?.planes) throw new Error('no flat walls');
  // (it tells, spot by spot, what belongs to the wall: never from a smaller, blended copy)
  mask.generateMipmaps = false;
  mask.minFilter = THREE.LinearFilter;
  return { ...extras, nodes, picture, mask };
}

/**
 * @returns {Promise<null | { patches: { name: string, kind: string, surface: string, pieceId: string|null,
 *   geometry: THREE.BufferGeometry, texture: THREE.Texture }[], pieces: Map<string, { geometry, texture }[]>,
 *   ghosts: Record<string, number[][]>, flat: null | { nodes, planes, picture: THREE.Texture, mask: THREE.Texture },
 *   dispose(): void }>}
 */
export async function loadStage2Assets(manifest) {
  if (!manifest?.holePatchesUri && !manifest?.rebuiltPieces?.length) return null;
  const owned = [];
  const patches = [];
  const pieces = new Map();
  // per piece, the scan's wall and floor triangles that go with its spot once it moves (its shadow on the wall, the
  // wall coloured from photos with the piece in front), as [chunk, a, b, c]
  let ghosts = {};
  if (manifest.holePatchesUri) {
    try {
      const { parts, textures, extras } = await loadGlbParts(manifest.holePatchesUri);
      ghosts = extras?.ghosts || {};
      owned.push(...parts, ...textures.map(texture => ({ texture })));
      for (const p of parts) {
        if (!p.texture) continue;
        const [kind, a, b] = p.name.split('__');
        // hole__<surface>__<n> | piece__<piece id>__<surface>
        patches.push({ ...p, kind, surface: kind === 'piece' ? b : a, pieceId: kind === 'piece' ? a : null });
      }
    } catch {
      // the room keeps its plain backing
    }
  }
  // the ceiling and walls as clean flat pictures (components/flatSheets.js)
  let flat = null;
  if (patches.length && manifest.flatSheetsUri) {
    try {
      flat = await loadFlatSheets(manifest.flatSheetsUri);
      owned.push({ texture: flat.picture }, { texture: flat.mask });
    } catch {
      flat = null; // the room shows them as they were scanned
    }
  }
  for (const e of manifest.rebuiltPieces || []) {
    try {
      const { parts, textures } = await loadGlbParts(e.uri);
      owned.push(...parts, ...textures.map(texture => ({ texture })));
      if (parts.length) pieces.set(e.id, parts);
    } catch {
      // that piece moves as its scanned triangles
    }
  }
  return {
    patches,
    pieces,
    ghosts,
    flat,
    dispose() {
      for (const p of patches) if (p.inRoom && p.inRoom.geometry !== p.geometry) p.inRoom.geometry.dispose();
      for (const o of owned) {
        o.geometry?.dispose();
        o.texture?.dispose();
      }
    }
  };
}
