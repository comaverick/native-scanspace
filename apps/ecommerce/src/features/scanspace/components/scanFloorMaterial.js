import * as THREE from 'three';
import { outlineDistance } from '../core/scanFloor';

/**
 * The new floor in a scanned room. The scan is drawn in its photos' own values (no lights), so the new floor is too:
 * the floor's colour times the light the photos saw on the old floor there (window light, the shade under and around
 * furniture, darker corners), so it sits in the room's own light instead of a flat, evenly lit sheet.
 */

/** Light map texel (m) and its largest side (texels). */
const LIGHT_TEXEL = 0.03;
const LIGHT_MAX = 256;
/** The light is read in blocks this wide (m), each its middle value: the old floor's own pattern (planks, tiles, a
 * print) and dark things lying flat on it (clothes, papers) don't darken it the way an average would. */
const LIGHT_BLOCK_M = 0.16;
const LIGHT_MIN = 0.6;
const LIGHT_MAX_GAIN = 1.4;

const FLOOR_LIGHT_VERTEX = `
precision highp float;
attribute vec3 aVertGain;
varying vec2 vUv;
varying vec3 vVertGain;
void main() {
  vUv = uv;
  vVertGain = aVertGain;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

// The scan's own colour (as its shader draws it), opaque where there is floor
const FLOOR_LIGHT_FRAGMENT = `
precision highp float;
uniform sampler2D uMap;
varying vec2 vUv;
varying vec3 vVertGain;
void main() {
  gl_FragColor = vec4(clamp(texture2D(uMap, vUv).rgb * vVertGain, 0.0, 1.0), 1.0);
}
`;

function boxBlur(src, w, h, r) {
  if (r < 1) return src;
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    let acc = 0;
    const row = y * w;
    for (let x = -r; x <= r; x++) acc += src[row + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / (2 * r + 1);
      acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / (2 * r + 1);
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

function median(values) {
  if (!values.length) return 0;
  const sorted = Float32Array.from(values).sort();
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * The given triangles (`masks[ci][t]`) of the scan drawn from straight above in their photos' colour, over the room
 * outline and 10 cm round it. Returns { pixels (RGBA, rows bottom first), w, h, minX, minZ, sizeX, sizeZ, texel } or
 * null where nothing was drawn or the picture cannot be read back.
 */
function topDownPicture(renderer, chunks, masks, polygon) {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const p of polygon) {
    minX = Math.min(minX, p.x);
    minZ = Math.min(minZ, p.z);
    maxX = Math.max(maxX, p.x);
    maxZ = Math.max(maxZ, p.z);
  }
  minX -= 0.1;
  minZ -= 0.1;
  maxX += 0.1;
  maxZ += 0.1;
  const sizeX = maxX - minX;
  const sizeZ = maxZ - minZ;
  if (!(sizeX > 0.3 && sizeZ > 0.3)) return null;
  const texel = Math.max(LIGHT_TEXEL, Math.max(sizeX, sizeZ) / LIGHT_MAX);
  const w = Math.max(8, Math.round(sizeX / texel));
  const h = Math.max(8, Math.round(sizeZ / texel));

  const scene = new THREE.Scene();
  const made = [];
  chunks.forEach((chunk, ci) => {
    const mask = masks[ci];
    if (!mask || !chunk.texture) return;
    const picked = [];
    for (let t = 0; t < mask.length; t++) if (mask[t]) picked.push(chunk.indices[t * 3], chunk.indices[t * 3 + 1], chunk.indices[t * 3 + 2]);
    if (!picked.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(chunk.positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(chunk.uvs, 2));
    geo.setAttribute('aVertGain', new THREE.BufferAttribute(chunk.vertGains, 3));
    geo.setIndex(new THREE.BufferAttribute(chunk.positions.length / 3 > 65535 ? Uint32Array.from(picked) : Uint16Array.from(picked), 1));
    const mat = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: chunk.texture } },
      vertexShader: FLOOR_LIGHT_VERTEX,
      fragmentShader: FLOOR_LIGHT_FRAGMENT,
      side: THREE.DoubleSide
    });
    made.push(geo, mat);
    scene.add(new THREE.Mesh(geo, mat));
  });
  if (!made.length) return null;

  const camera = new THREE.OrthographicCamera(-sizeX / 2, sizeX / 2, sizeZ / 2, -sizeZ / 2, 0.1, 20);
  camera.position.set(minX + sizeX / 2, 10, minZ + sizeZ / 2);
  camera.up.set(0, 0, -1);
  camera.lookAt(minX + sizeX / 2, 0, minZ + sizeZ / 2);
  camera.updateMatrixWorld();
  const target = new THREE.WebGLRenderTarget(w, h, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: true,
    stencilBuffer: false
  });
  const pixels = new Uint8Array(w * h * 4);
  const before = renderer.getRenderTarget();
  const clear = new THREE.Color();
  renderer.getClearColor(clear);
  const clearAlpha = renderer.getClearAlpha();
  let ok = true;
  try {
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, false);
    renderer.render(scene, camera);
    renderer.readRenderTargetPixels(target, 0, 0, w, h, pixels);
  } catch {
    ok = false;
  } finally {
    renderer.setRenderTarget(before);
    renderer.setClearColor(clear, clearAlpha);
    target.dispose();
    for (const m of made) m.dispose();
  }
  return ok ? { pixels, w, h, minX, minZ, sizeX, sizeZ, texel } : null;
}

/**
 * The light the photos saw on the old floor, from above: the floor triangles drawn top-down into a small picture,
 * read back, their pattern smoothed away, as a gain around 1 (0.5 in the texture's red = no change).
 * Returns { texture, box: Vector4(minX, minZ, sizeX, sizeZ) } or null where the picture cannot be read back.
 */
export function buildFloorLightMap(renderer, chunks, floorMask, polygon) {
  const picture = topDownPicture(renderer, chunks, floorMask, polygon);
  if (!picture) return null;
  const { pixels, w, h, minX, minZ, sizeX, sizeZ, texel } = picture;

  // Rows read back bottom first; the image's bottom is the room's far +z side. Texel (i, r): x from minX, z from minZ.
  const luma = new Float32Array(w * h);
  const seen = new Float32Array(w * h);
  const seenLumas = [];
  for (let j = 0; j < h; j++) {
    const r = h - 1 - j;
    for (let i = 0; i < w; i++) {
      const o = (j * w + i) * 4;
      if (pixels[o + 3] < 128) continue;
      const l = (0.299 * pixels[o] + 0.587 * pixels[o + 1] + 0.114 * pixels[o + 2]) / 255;
      luma[r * w + i] = l;
      seen[r * w + i] = 1;
      seenLumas.push(l);
    }
  }
  // Too little floor seen to tell its light
  if (seenLumas.length < 0.08 * w * h) return null;
  const reference = Math.max(0.05, median(seenLumas));
  // Each block's middle value where enough floor was seen in it
  const bs = Math.max(2, Math.round(LIGHT_BLOCK_M / texel));
  const bw = Math.ceil(w / bs);
  const bh = Math.ceil(h / bs);
  let blocks = new Float32Array(bw * bh).fill(NaN);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const list = [];
      for (let r = by * bs; r < Math.min(h, (by + 1) * bs); r++) {
        for (let i = bx * bs; i < Math.min(w, (bx + 1) * bs); i++) if (seen[r * w + i]) list.push(luma[r * w + i]);
      }
      if (list.length >= 0.25 * bs * bs) blocks[by * bw + bx] = median(list);
    }
  }
  // Blocks with no floor seen (under furniture, holes, outside the scan) from their neighbours, a ring at a time, each
  // ring a step nearer the room's usual light (what was seen at the scan's edge says little about a metre away)
  for (let pass = 0; pass < Math.max(bw, bh); pass++) {
    let missing = 0;
    const next = new Float32Array(blocks);
    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++) {
        if (!Number.isNaN(blocks[by * bw + bx])) continue;
        let sum = 0;
        let count = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const x = bx + dx;
            const y = by + dy;
            if (x < 0 || y < 0 || x >= bw || y >= bh) continue;
            const v = blocks[y * bw + x];
            if (!Number.isNaN(v)) {
              sum += v;
              count++;
            }
          }
        }
        if (count) next[by * bw + bx] = sum / count + (reference - sum / count) * 0.3;
        else missing++;
      }
    }
    blocks = next;
    if (!missing) break;
  }
  // Back to texels (bilinear between block centres), then softened
  const fine = new Float32Array(w * h);
  for (let r = 0; r < h; r++) {
    const fy = Math.max(0, Math.min(bh - 1.001, (r + 0.5) / bs - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(bh - 1, y0 + 1);
    for (let i = 0; i < w; i++) {
      const fx = Math.max(0, Math.min(bw - 1.001, (i + 0.5) / bs - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(bw - 1, x0 + 1);
      const v = k => (Number.isNaN(blocks[k]) ? reference : blocks[k]);
      const tx = fx - x0;
      const ty = fy - y0;
      const top = v(y0 * bw + x0) * (1 - tx) + v(y0 * bw + x1) * tx;
      const bottom = v(y1 * bw + x0) * (1 - tx) + v(y1 * bw + x1) * tx;
      fine[r * w + i] = top * (1 - ty) + bottom * ty;
    }
  }
  const soft = boxBlur(boxBlur(fine, w, h, Math.max(1, Math.round(bs / 2))), w, h, Math.max(1, Math.round(bs / 2)));
  const data = new Uint8Array(w * h * 4);
  for (let r = 0; r < h; r++) {
    const z = minZ + (r + 0.5) * (sizeZ / h);
    for (let i = 0; i < w; i++) {
      const x = minX + (i + 0.5) * (sizeX / w);
      const k = r * w + i;
      let gain = Math.max(LIGHT_MIN, Math.min(LIGHT_MAX_GAIN, soft[k] / reference));
      // a little shade where floor meets wall, which smoothing takes out of the photos' light
      const edge = Math.min(1, outlineDistance(x, z, polygon) / 0.25);
      gain *= 0.84 + 0.16 * edge * (2 - edge);
      const o = k * 4;
      data[o] = Math.round(Math.max(0, Math.min(255, gain * 127.5)));
      data[o + 1] = data[o];
      data[o + 2] = data[o];
      data[o + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return { texture, box: new THREE.Vector4(minX, minZ, sizeX, sizeZ) };
}

/** Floor colour is read in blocks this wide (m), each its middle value per channel. */
const COLOUR_BLOCK_M = 0.3;
/** Floor that rose into a piece still looks like the floor near it: its colour's share of red, green and blue within
 * this of the floor's, and its brightness within these times (the shade by furniture darkens it). */
const FLOOR_CHROMA_NEAR = 0.045;
const FLOOR_LUMA_LOW = 0.45;
const FLOOR_LUMA_HIGH = 1.6;

/**
 * `found.pieceFloor` and `found.rise` (flat bits low down that join the floor without a step, in pieces and not) hold
 * the floor the scan bent up, but also a blanket or clothes lying flat. Those do not look like the floor near them:
 * each such triangle whose photo colour, seen from above, is unlike the old floor's colour nearby leaves `pieceFloor`;
 * each floor-like one of `rise` joins `floor`.
 * `draw(mask)` gives [chunks, masks] to draw a per-chunk triangle mask of `chunks` with (each chunk with its
 * `texture`); the same chunks when they carry their textures. Changes `found` in place, once; false when the pictures
 * could not be made (try again later).
 */
export function keepFloorLikePieceFloor(renderer, chunks, found, polygon, draw = mask => [chunks, mask]) {
  if (found.colourChecked) return true;
  const rises = found.pieceFloor.map((m, ci) => {
    const more = found.rise?.[ci];
    if (!more) return m;
    const out = new Uint8Array(m.length);
    for (let t = 0; t < m.length; t++) out[t] = m[t] || more[t] ? 1 : 0;
    return out;
  });
  if (!rises.some(m => m && m.some(v => v))) {
    found.colourChecked = true;
    return true;
  }
  const floorPicture = topDownPicture(renderer, ...draw(found.floor), polygon);
  const risePicture = floorPicture && topDownPicture(renderer, ...draw(rises), polygon);
  if (!floorPicture || !risePicture) return false;
  const { w, h, minX, minZ, sizeX, sizeZ, texel } = floorPicture;
  // the old floor's colour, block by block, gaps from neighbours
  const bs = Math.max(2, Math.round(COLOUR_BLOCK_M / texel));
  const bw = Math.ceil(w / bs);
  const bh = Math.ceil(h / bs);
  let blocks = new Float32Array(bw * bh * 3).fill(NaN);
  const all = [[], [], []];
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const lists = [[], [], []];
      for (let j = by * bs; j < Math.min(h, (by + 1) * bs); j++) {
        for (let i = bx * bs; i < Math.min(w, (bx + 1) * bs); i++) {
          const o = (j * w + i) * 4;
          if (floorPicture.pixels[o + 3] < 128) continue;
          for (let c = 0; c < 3; c++) {
            lists[c].push(floorPicture.pixels[o + c]);
            all[c].push(floorPicture.pixels[o + c]);
          }
        }
      }
      if (lists[0].length >= 0.15 * bs * bs) for (let c = 0; c < 3; c++) blocks[(by * bw + bx) * 3 + c] = median(lists[c]);
    }
  }
  if (all[0].length < 50) return false;
  const usual = all.map(median);
  for (let pass = 0; pass < Math.max(bw, bh); pass++) {
    let missing = 0;
    const next = new Float32Array(blocks);
    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++) {
        const k = (by * bw + bx) * 3;
        if (!Number.isNaN(blocks[k])) continue;
        const sum = [0, 0, 0];
        let count = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const x = bx + dx;
            const y = by + dy;
            if (x < 0 || y < 0 || x >= bw || y >= bh || Number.isNaN(blocks[(y * bw + x) * 3])) continue;
            for (let c = 0; c < 3; c++) sum[c] += blocks[(y * bw + x) * 3 + c];
            count++;
          }
        }
        if (count) for (let c = 0; c < 3; c++) next[k + c] = sum[c] / count;
        else missing++;
      }
    }
    blocks = next;
    if (!missing) break;
  }
  const shares = rgb => {
    const total = rgb[0] + rgb[1] + rgb[2] + 3;
    return [(rgb[0] + 1) / total, (rgb[1] + 1) / total, (rgb[2] + 1) / total];
  };
  const luma = rgb => 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2] + 1;
  let dropped = 0;
  let kept = 0;
  let joined = 0;
  chunks.forEach((chunk, ci) => {
    const inPiece = found.pieceFloor[ci];
    const loose = found.rise?.[ci];
    const P = chunk.positions;
    const I = chunk.indices;
    for (let t = 0; t < inPiece.length; t++) {
      if (!inPiece[t] && !loose?.[t]) continue;
      const x = (P[I[t * 3] * 3] + P[I[t * 3 + 1] * 3] + P[I[t * 3 + 2] * 3]) / 3;
      const z = (P[I[t * 3] * 3 + 2] + P[I[t * 3 + 1] * 3 + 2] + P[I[t * 3 + 2] * 3 + 2]) / 3;
      const i = Math.floor(((x - minX) / sizeX) * w);
      const r = Math.floor(((z - minZ) / sizeZ) * h);
      if (i < 0 || r < 0 || i >= w || r >= h) continue;
      // rows read back bottom first; the picture's bottom is the room's far +z side
      const o = ((h - 1 - r) * w + i) * 4;
      if (risePicture.pixels[o + 3] < 128) continue;
      const seen = [risePicture.pixels[o], risePicture.pixels[o + 1], risePicture.pixels[o + 2]];
      const bk = (Math.min(bh - 1, Math.floor((h - 1 - r) / bs)) * bw + Math.min(bw - 1, Math.floor(i / bs))) * 3;
      const ref = Number.isNaN(blocks[bk]) ? usual : [blocks[bk], blocks[bk + 1], blocks[bk + 2]];
      const a = shares(seen);
      const b = shares(ref);
      const near = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < FLOOR_CHROMA_NEAR;
      const ratio = luma(seen) / luma(ref);
      const floorLike = near && ratio > FLOOR_LUMA_LOW && ratio < FLOOR_LUMA_HIGH;
      if (inPiece[t]) {
        if (floorLike) kept++;
        else {
          inPiece[t] = 0;
          dropped++;
        }
      } else if (floorLike) {
        found.floor[ci][t] = 1;
        joined++;
      }
    }
  });
  found.stats.pieceFloorUnlike = dropped;
  found.stats.pieceFloor = kept;
  found.stats.riseJoined = joined;
  found.topAt = undefined;
  found.colourChecked = true;
  return true;
}

/** How bright the photos are overall, from the walls' plain colour as seen: the new floor is shown alike. */
export function scanExposure(chunks) {
  const values = [];
  for (const chunk of chunks) {
    const W = chunk.wallIndices;
    const L = chunk.wallLumas;
    if (!W || !L) continue;
    const step = Math.max(1, Math.floor(W.length / 400));
    for (let v = 0; v < W.length; v += step) if (W[v] >= 0 && L[v] > 0.05) values.push(L[v]);
  }
  if (values.length < 20) return 0.94;
  return Math.max(0.78, Math.min(1.02, 0.55 + 0.5 * median(values) / 0.85));
}

const FLOOR_VERTEX = `
precision highp float;
varying vec3 vWorld;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

const FLOOR_FRAGMENT = `
precision highp float;
uniform sampler2D uDiff;
uniform sampler2D uNormal;
uniform sampler2D uRough;
uniform sampler2D uLight;
uniform vec3 uTarget;
uniform vec3 uRef;
uniform float uContrast;
uniform float uScale;
uniform float uRot;
uniform float uTiles;
uniform float uTileSize;
uniform float uFlipY;
uniform vec4 uLightBox;
uniform float uHasLight;
uniform float uExposure;
uniform float uGloss;
uniform float uRelief;
varying vec3 vWorld;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

// Clean stone inside the slabs of the tile picture (x0, y0, x1, y1 in the picture, top down): each 60 cm tile takes a
// square from one of them, so no tile shows the picture's own grout
vec4 slab(float i) {
  if (i < 1.0) return vec4(0.375, 0.03, 0.725, 0.245);
  if (i < 2.0) return vec4(0.12, 0.03, 0.355, 0.245);
  if (i < 3.0) return vec4(0.245, 0.28, 0.48, 0.505);
  if (i < 4.0) return vec4(0.675, 0.28, 0.865, 0.505);
  if (i < 5.0) return vec4(0.125, 0.535, 0.355, 0.76);
  if (i < 6.0) return vec4(0.38, 0.535, 0.745, 0.76);
  if (i < 7.0) return vec4(0.775, 0.535, 0.995, 0.76);
  return vec4(0.51, 0.79, 0.87, 0.985);
}

void main() {
  float c = cos(uRot);
  float s = sin(uRot);
  vec2 p = vec2(c * vWorld.x - s * vWorld.z, s * vWorld.x + c * vWorld.z);
  vec2 uv;
  float grout = 0.0;
  float bevel = 1.0;
  if (uTiles > 0.5) {
    vec2 cell = floor(p / uTileSize);
    vec2 local = p / uTileSize - cell;
    float pick = floor(hash(cell) * 8.0);
    vec4 r = slab(pick);
    float size = 0.17;
    vec2 at = vec2(r.x + hash(cell + 17.0) * max(0.0, r.z - r.x - size), r.y + hash(cell + 31.0) * max(0.0, r.w - r.y - size));
    float turn = floor(hash(cell + 7.0) * 4.0);
    vec2 q = local;
    if (turn > 0.5) q = vec2(q.y, 1.0 - q.x);
    if (turn > 1.5) q = vec2(q.y, 1.0 - q.x);
    if (turn > 2.5) q = vec2(q.y, 1.0 - q.x);
    uv = at + q * size;
    uv.y = mix(uv.y, 1.0 - uv.y, uFlipY);
    // 2 mm joints, a soft edge on each tile
    vec2 edgeM = min(local, 1.0 - local) * uTileSize;
    float edge = min(edgeM.x, edgeM.y);
    grout = 1.0 - smoothstep(0.0009, 0.0016, edge);
    bevel = mix(0.93, 1.0, smoothstep(0.0016, 0.0045, edge));
  } else {
    uv = p * uScale;
  }
  vec3 diff = texture2D(uDiff, uv).rgb;
  vec3 albedo = uTarget * pow(max(diff / uRef, vec3(0.001)), vec3(uContrast));
  // grain and joints in relief, lit from one side
  vec3 n = texture2D(uNormal, uv).xyz * 2.0 - 1.0;
  float relief = 1.0 + uRelief * dot(n.xy, vec2(0.55, 0.45));
  albedo = albedo * relief * bevel;
  albedo = mix(albedo, uTarget * 0.74, grout);
  float light = 1.0;
  if (uHasLight > 0.5) {
    vec2 lu = (vWorld.xz - uLightBox.xy) / uLightBox.zw;
    light = texture2D(uLight, clamp(lu, 0.0, 1.0)).r * 2.0;
  }
  vec3 col = albedo * light * uExposure;
  // a soft sheen toward a low view, stronger on smooth parts (none in the joints)
  vec3 view = normalize(cameraPosition - vWorld);
  float fres = 0.04 + 0.96 * pow(1.0 - clamp(view.y, 0.0, 1.0), 5.0);
  float sheen = 1.0 - texture2D(uRough, uv).r;
  col += vec3(fres * sheen * uGloss * (1.0 - grout) * min(light, 1.2) * 0.32);
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

/** A '#rrggbb' colour as stored (0–1), the way the photos and pictures hold theirs. */
function srgbOf(hex) {
  const clean = typeof hex === 'string' ? hex.replace('#', '') : '';
  const ok = /^[0-9a-f]{6}$/i.test(clean);
  const v = k => (ok ? parseInt(clean.slice(k, k + 2), 16) : [185, 157, 122][k / 2]) / 255;
  return new THREE.Vector3(v(0), v(2), v(4));
}

/** Average colour of each floor picture, as stored. */
const PICTURE_MEAN = {
  wood: new THREE.Vector3(0.505, 0.378, 0.262),
  tile: new THREE.Vector3(0.78, 0.65, 0.48)
};

/**
 * The scanned room's new floor. `maps` is the picture set from loadPbrFloorMaps (its `diffRaw`), `light` the result
 * of buildFloorLightMap (or null), `exposure` from scanExposure.
 */
export function createScanFloorMaterial(floorMaterial, maps, kind, light, exposure) {
  const tiles = kind === 'tile';
  const vinyl = floorMaterial.kind === 'vinyl';
  const metres = tiles ? 1 : vinyl ? 1.6 : 1.7;
  const rot = (floorMaterial.rotation || 0) * Math.PI / 180 + (tiles ? 0 : Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uDiff: { value: maps.diffRaw || maps.diff },
      uNormal: { value: maps.normal },
      uRough: { value: maps.roughness },
      uLight: { value: light?.texture || null },
      uTarget: { value: srgbOf(floorMaterial.color) },
      uRef: { value: PICTURE_MEAN[tiles ? 'tile' : 'wood'] },
      uContrast: { value: tiles ? 0.45 : vinyl ? 0.7 : 1.0 },
      uScale: { value: 1 / metres },
      uRot: { value: rot },
      uTiles: { value: tiles ? 1 : 0 },
      uTileSize: { value: Math.max(0.2, Math.min(1.2, floorMaterial.tileSize || 0.6)) },
      uFlipY: { value: (maps.diffRaw || maps.diff).flipY ? 1 : 0 },
      uLightBox: { value: light?.box || new THREE.Vector4(0, 0, 1, 1) },
      uHasLight: { value: light ? 1 : 0 },
      uExposure: { value: exposure },
      uGloss: { value: tiles ? 0.55 : vinyl ? 0.6 : 0.45 },
      uRelief: { value: tiles ? 0.12 : vinyl ? 0.08 : 0.22 }
    },
    vertexShader: FLOOR_VERTEX,
    fragmentShader: FLOOR_FRAGMENT
  });
  // the pictures and light map belong to the viewer, not to this floor
  mat.userData = { sharedMap: true };
  return mat;
}

const baseCuts = new WeakMap();
const floorTopIds = new WeakMap();
let nextFloorTopId = 1;

/**
 * A solid furniture model without the old floor it was made with: the cloud's models are closed at the bottom, and
 * that base often reaches past the piece with the old floor's photo on it; where the scan's floor rose a few cm into
 * the piece's foot, the model copied that too, as a raised slab. Over a new floor both go:
 * - downward-facing triangles within 3 cm above `baseY` (a blanket or clothes lying flat face up, and stay);
 * - with `floor` ({ toScan, topAt, ground }): triangles lying on the scanned floor's top (within 2 cm) where the
 *   floor rose (more than 3 cm over the room's floor). `toScan` takes the model's own coordinates to the scan's,
 *   `topAt(x, z)` is `scanFloorTop`'s and `ground(x, z)` the room's floor height.
 * The rest of the model shares the same attributes. Kept per geometry, base height and floor.
 */
export function withoutFloorBase(geometry, baseY, floor = null) {
  const P = geometry.attributes?.position;
  if (!P) return geometry;
  let byBase = baseCuts.get(geometry);
  if (!byBase) baseCuts.set(geometry, (byBase = new Map()));
  let floorKey = '';
  if (floor) {
    if (!floorTopIds.has(floor.topAt)) floorTopIds.set(floor.topAt, nextFloorTopId++);
    floorKey = `${floorTopIds.get(floor.topAt)}:${Array.from(floor.toScan.elements, v => v.toFixed(3)).join(',')}`;
  }
  const key = `${baseY.toFixed(3)}|${floorKey}`;
  if (byBase.has(key)) return byBase.get(key);
  const I = geometry.index ? geometry.index.array : null;
  const n = I ? I.length / 3 : P.count / 3;
  const keep = [];
  const top = baseY + 0.03;
  const e = floor ? floor.toScan.elements : null;
  const corner = [0, 0, 0];
  for (let t = 0; t < n; t++) {
    const a = I ? I[t * 3] : t * 3;
    const b = I ? I[t * 3 + 1] : t * 3 + 1;
    const c = I ? I[t * 3 + 2] : t * 3 + 2;
    const ay = P.getY(a);
    const by = P.getY(b);
    const cy = P.getY(c);
    const ux = P.getX(b) - P.getX(a);
    const uy = by - ay;
    const uz = P.getZ(b) - P.getZ(a);
    const vx = P.getX(c) - P.getX(a);
    const vy = cy - ay;
    const vz = P.getZ(c) - P.getZ(a);
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    // the closed bottom faces down (drawn from both sides, it shows from above where it reaches past the piece)
    if (len > 1e-12 && ny / len < -0.6 && Math.max(ay, by, cy) < top) continue;
    if (e) {
      let onFloor = true;
      let risen = false;
      for (const v of [a, b, c]) {
        const x = P.getX(v);
        const y = P.getY(v);
        const z = P.getZ(v);
        corner[0] = e[0] * x + e[4] * y + e[8] * z + e[12];
        corner[1] = e[1] * x + e[5] * y + e[9] * z + e[13];
        corner[2] = e[2] * x + e[6] * y + e[10] * z + e[14];
        const floorTop = floor.topAt(corner[0], corner[2]);
        if (!(Math.abs(corner[1] - floorTop) < 0.02)) {
          onFloor = false;
          break;
        }
        if (floorTop - floor.ground(corner[0], corner[2]) > 0.03) risen = true;
      }
      if (onFloor && risen) continue;
    }
    keep.push(a, b, c);
  }
  let out = geometry;
  if (keep.length < n * 3) {
    out = new THREE.BufferGeometry();
    for (const name of Object.keys(geometry.attributes)) out.setAttribute(name, geometry.attributes[name]);
    out.setIndex(P.count > 65535 ? new THREE.BufferAttribute(Uint32Array.from(keep), 1) : new THREE.BufferAttribute(Uint16Array.from(keep), 1));
  }
  byBase.set(key, out);
  return out;
}
