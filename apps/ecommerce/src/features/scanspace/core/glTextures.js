import { Asset } from 'expo-asset';
import { Platform } from 'react-native';
import * as THREE from 'three';

const woodDiffMod = require('@/assets/scanspace/flooring/wood_floor_diff_1k.jpg');
const woodNorMod = require('@/assets/scanspace/flooring/wood_floor_nor_gl_1k.jpg');
const woodRoughMod = require('@/assets/scanspace/flooring/wood_floor_rough_1k.jpg');
const stoneDiffMod = require('@/assets/scanspace/flooring/floor_tiles_04_diff_1k.jpg');
const stoneNorMod = require('@/assets/scanspace/flooring/floor_tiles_04_nor_gl_1k.jpg');
const stoneRoughMod = require('@/assets/scanspace/flooring/floor_tiles_04_rough_1k.jpg');
const pbrCache = new Map();

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return [225, 220, 212];
  return [parseInt(clean.slice(0, 2), 16), parseInt(clean.slice(2, 4), 16), parseInt(clean.slice(4, 6), 16)];
}

/**
 * Generates an instant, zero-DOM procedural RGBA DataTexture for paint, wood, vinyl, or tile.
 * Works identically on iOS expo-gl, Android expo-gl, and Web.
 */
export function createProceduralSurfaceTexture(mat) {
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  const [br, bg, bb] = hexToRgb(mat.color || '#e6e1d8');
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = br;
      let g = bg;
      let b = bb;
      if (mat.kind === 'wood' || mat.kind === 'vinyl') {
        const plankRow = Math.floor(y / 32);
        const plankOffset = plankRow % 2 * 64;
        const seamY = y % 32 === 0;
        const seamX = (x + plankOffset) % size === 0;
        const grain = Math.sin((y + Math.sin(x * 0.08 + plankRow * 1.7) * 2.5) * 0.55) * 7 + (plankRow * 37 % 11 - 5) * 1.4;
        const dark = seamY || seamX ? 0.72 : 1.0;
        r = Math.max(0, Math.min(255, Math.round((br + grain) * dark)));
        g = Math.max(0, Math.min(255, Math.round((bg + grain * 0.85) * dark)));
        b = Math.max(0, Math.min(255, Math.round((bb + grain * 0.65) * dark)));
      } else if (mat.kind === 'tile') {
        const grout = x < 3 || y < 3 || x === 64 || y === 64;
        if (grout) {
          r = Math.min(255, Math.round(br * 0.8 + 46));
          g = Math.min(255, Math.round(bg * 0.8 + 46));
          b = Math.min(255, Math.round(bb * 0.8 + 46));
        } else {
          const speckle = ((x * 19 + y * 43 ^ x * y) & 7) - 3;
          r = Math.max(0, Math.min(255, br + speckle));
          g = Math.max(0, Math.min(255, bg + speckle));
          b = Math.max(0, Math.min(255, bb + speckle));
        }
      } else {
        // Subtle fine matte paint stipple
        const stipple = ((x * 13 + y * 29 ^ x + y * 3) & 3) - 1;
        r = Math.max(0, Math.min(255, br + stipple));
        g = Math.max(0, Math.min(255, bg + stipple));
        b = Math.max(0, Math.min(255, bb + stipple));
      }
      const idx = (y * size + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.center.set(0.5, 0.5);
  texture.rotation = (mat.rotation || 0) * Math.PI / 180;
  const tile = Math.max(0.15, mat.tileSize || 0.6);
  texture.repeat.set(1 / tile, 1 / tile);
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/** Floor maps are seen at a slant across the room: mipmaps, or far planks and tiles shimmer. */
function withMipmaps(tex) {
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 8;
}

async function loadExpoTexture(moduleId, isColor, mipmaps = false) {
  try {
    const asset = Asset.fromModule(moduleId);
    await asset.downloadAsync();
    const uri = asset.localUri || asset.uri;
    if (!uri) return null;
    if (Platform.OS === 'web') {
      return await new Promise(resolve => {
        new THREE.TextureLoader().load(uri, tex => {
          tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
          tex.wrapS = THREE.RepeatWrapping;
          tex.wrapT = THREE.RepeatWrapping;
          tex.minFilter = THREE.LinearFilter;
          tex.magFilter = THREE.LinearFilter;
          tex.generateMipmaps = false;
          if (mipmaps) withMipmaps(tex);
          tex.needsUpdate = true;
          resolve(tex);
        }, undefined, () => resolve(null));
      });
    }

    // Native expo-gl accepts { localUri, width, height } directly in texImage2D
    const tex = new THREE.Texture({
      localUri: uri,
      width: asset.width || 1024,
      height: asset.height || 1024
    });
    tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.flipY = false;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    if (mipmaps) withMipmaps(tex);
    tex.needsUpdate = true;
    return tex;
  } catch {
    return null;
  }
}

/**
 * Loads the real 1K PBR wood or stone floor map set (diffuse + normal + roughness)
 * from assets/scanspace/flooring/. Falls back gracefully to null if unavailable.
 */
export function loadPbrFloorMaps(kind) {
  const existing = pbrCache.get(kind);
  if (existing) return existing;
  const mods = kind === 'wood' ? [woodDiffMod, woodNorMod, woodRoughMod] : [stoneDiffMod, stoneNorMod, stoneRoughMod];
  // (the colour map twice: decoded for the lit plain-room floor, and as stored for the scanned room's floor, which is
  // drawn in the photos' own values like the scan around it)
  const promise = Promise.all([loadExpoTexture(mods[0], true, true), loadExpoTexture(mods[1], false, true), loadExpoTexture(mods[2], false, true), loadExpoTexture(mods[0], false, true)]).then(([diff, normal, roughness, diffRaw]) => {
    if (!diff || !normal || !roughness) return null;
    return {
      diff,
      diffRaw,
      normal,
      roughness
    };
  }).catch(() => null);
  pbrCache.set(kind, promise);
  return promise;
}

/**
 * Computes linear tint color matching customer/src/features/scanspace/core/scanFloorMaterial.js
 * so PBR wood/stone textures preserve natural grain & mineral variation while matching finish tone.
 */
export function computeFloorTintColor(hexColor, kind) {
  const ref = kind === 'wood' ? [0.217614, 0.117465, 0.055411] : [0.572129, 0.382307, 0.192417];
  const selected = new THREE.Color(hexColor || '#b99d7a');
  return new THREE.Color().setRGB(Math.min(2.2, selected.r / ref[0]), Math.min(2.2, selected.g / ref[1]), Math.min(2.2, selected.b / ref[2]));
}
