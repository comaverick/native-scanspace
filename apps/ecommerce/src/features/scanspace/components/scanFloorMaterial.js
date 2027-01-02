import * as THREE from 'three';
import { floorThings, TALL } from '../core/floorThings';
import { chunkShape, finish, outlineDistance } from '../core/scanFloor';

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

/** Per renderer, the vertex shaders `drawScan` keeps a material of. */
const shaders = new WeakMap();

/** The given triangles of the scan in their photos' colour, drawn into a w x h picture and read back (RGBA, rows
 * bottom first), or null. */
function drawScan(renderer, chunks, masks, w, h, camera, vertexShader = FLOOR_LIGHT_VERTEX, uniforms = {}) {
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
    // (three sorts by it, and would work it out for each picture again)
    const ball = chunk.ball || chunkShape(chunk);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(ball.x, ball.y, ball.z), ball.r);
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...uniforms, uMap: { value: chunk.texture } },
      vertexShader,
      fragmentShader: FLOOR_LIGHT_FRAGMENT,
      side: THREE.DoubleSide
    });
    // (the first of a kind stays: with none left the shader is thrown away, and made again for the next picture)
    if (!shaders.has(renderer)) shaders.set(renderer, new Set());
    made.push(geo);
    if (shaders.get(renderer).has(vertexShader)) made.push(mat);
    else shaders.get(renderer).add(vertexShader);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    scene.add(mesh);
  });
  if (!made.length) return null;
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
  return ok ? pixels : null;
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

  const camera = new THREE.OrthographicCamera(-sizeX / 2, sizeX / 2, sizeZ / 2, -sizeZ / 2, 0.1, 20);
  camera.position.set(minX + sizeX / 2, 10, minZ + sizeZ / 2);
  camera.up.set(0, 0, -1);
  camera.lookAt(minX + sizeX / 2, 0, minZ + sizeZ / 2);
  camera.updateMatrixWorld();
  const pixels = drawScan(renderer, chunks, masks, w, h, camera);
  return pixels ? { pixels, w, h, minX, minZ, sizeX, sizeZ, texel } : null;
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
  return { texture: smoothTexture(data, w, h), box: new THREE.Vector4(minX, minZ, sizeX, sizeZ) };
}

/** Floor colour is read in blocks this wide (m), each its middle value per channel. */
const COLOUR_BLOCK_M = 0.3;
/** Floor that rose into a piece still looks like the floor near it: its colour's share of red, green and blue within
 * this of the floor's, and its brightness within these times (the shade by furniture darkens it). */
const FLOOR_CHROMA_NEAR = 0.045;
const FLOOR_LUMA_LOW = 0.45;
const FLOOR_LUMA_HIGH = 1.6;

/** The old floor's colour from its picture, block by block (rows bottom first), gaps from neighbours; null where too little was seen. */
function floorColourBlocks(floorPicture) {
  const { w, h, texel } = floorPicture;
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
  if (all[0].length < 50) return null;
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
  return { blocks, bw, bh, bs, usual };
}

/** Things lying flat on the floor (a mat, clothes) are looked for on squares this wide (m): this much of the room (m²) or
 * more in one patch, of a tint this far off the floor's, where it is light enough (against the floor's usual
 * brightness) to tell. */
const THING_CELL = 0.03;
const THING_AREA = 0.02;
const THING_CHROMA = 0.11;
const THING_LIGHT = 0.2;
/** Darker than this, and of the floor's own hue (this close in direction, no paler), it is floor in a hard shadow. */
const SHADOW_LIGHT = 0.4;
const SHADOW_HUE = 0.93;

/** Turns patches of `value` in `cells` smaller than `least` cells into the other value. */
function dropSmallPatches(cells, w, h, value, least) {
  const seen = new Uint8Array(cells.length);
  for (let start = 0; start < cells.length; start++) {
    if (seen[start] || cells[start] !== value) continue;
    const patch = [start];
    seen[start] = 1;
    for (let k = 0; k < patch.length; k++) {
      const x = patch[k] % w;
      const y = Math.floor(patch[k] / w);
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        const i = ny * w + nx;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h || seen[i] || cells[i] !== value) continue;
        seen[i] = 1;
        patch.push(i);
      }
    }
    if (patch.length < least) for (const i of patch) cells[i] = 1 - value;
  }
}

/** Where such things lie: { cells (rows from the room's far +z side), w, h, bs (picture pixels a cell) }, from a
 * `topDownPicture` of all that lies low and flat and the floor's `usual` colour. */
function thingsOnFloor(picture, usual) {
  const { pixels, texel } = picture;
  const bs = Math.max(1, Math.round(THING_CELL / texel));
  const w = Math.ceil(picture.w / bs);
  const h = Math.ceil(picture.h / bs);
  const total = usual[0] + usual[1] + usual[2] + 3;
  const luma = (red, green, blue) => 0.299 * red + 0.587 * green + 0.114 * blue + 1;
  const least = THING_LIGHT * luma(...usual);
  const hue = usual.map(v => (v + 1) / total - 1 / 3);
  const strong = Math.hypot(...hue);
  const shadowed = (rgb, sum) => {
    if (luma(...rgb) > SHADOW_LIGHT * luma(...usual)) return false;
    const own = rgb.map(v => (v + 1) / sum - 1 / 3);
    const size = Math.hypot(...own);
    return size > 0.8 * strong && own[0] * hue[0] + own[1] * hue[1] + own[2] * hue[2] > SHADOW_HUE * size * strong;
  };
  const unlike = new Float32Array(w * h);
  const seen = new Float32Array(w * h);
  for (let j = 0; j < picture.h; j++) {
    for (let i = 0; i < picture.w; i++) {
      const o = (j * picture.w + i) * 4;
      if (pixels[o + 3] < 128) continue;
      const cell = Math.floor(j / bs) * w + Math.floor(i / bs);
      seen[cell]++;
      const sum = pixels[o] + pixels[o + 1] + pixels[o + 2] + 3;
      const far = Math.hypot(...[0, 1, 2].map(c => (pixels[o + c] + 1) / sum - (usual[c] + 1) / total));
      if (far > THING_CHROMA && luma(pixels[o], pixels[o + 1], pixels[o + 2]) > least && !shadowed([pixels[o], pixels[o + 1], pixels[o + 2]], sum)) unlike[cell]++;
    }
  }
  const a = boxBlur(unlike, w, h, 1);
  const b = boxBlur(seen, w, h, 1);
  const cells = new Uint8Array(w * h);
  for (let i = 0; i < cells.length; i++) cells[i] = b[i] > 0 && a[i] > 0.5 * b[i] ? 1 : 0;
  const patch = Math.ceil(THING_AREA / (bs * texel) ** 2);
  dropSmallPatches(cells, w, h, 1, patch);
  dropSmallPatches(cells, w, h, 0, patch);
  return { cells, w, h, bs };
}

/** How high (m) what lies low stands over the floor in each square of `picture`, and where something stands taller (see floorThings). */
function* liesLow(chunks, height, { w, h, minX, minZ, sizeX, sizeZ }) {
  const ground = Float32Array.from({ length: w * h }, (_, k) => height(minX + (k % w + 0.5) / w * sizeX, minZ + (1 - (Math.floor(k / w) + 0.5) / h) * sizeZ));
  const rise = new Float32Array(w * h);
  const tall = new Uint8Array(w * h);
  for (let ci = 0; ci < chunks.length; ci++) {
    const P = chunks[ci].positions;
    for (let v = 0; v < P.length; v += 3) {
      if (P[v + 1] > 1.2) continue;
      const i = Math.floor((P[v] - minX) / sizeX * w);
      const j = h - 1 - Math.floor((P[v + 2] - minZ) / sizeZ * h);
      if (i < 0 || j < 0 || i >= w || j >= h) continue;
      const over = P[v + 1] - ground[j * w + i];
      if (over > TALL) tall[j * w + i] = 1;
      else if (over > rise[j * w + i]) rise[j * w + i] = over;
    }
    if (ci % 24 === 23) yield;
  }
  return { rise, tall };
}

/** The floor's own colour round each square of a picture: between the middles of `colours`' blocks (see floorColourBlocks). */
function blocksAt({ blocks, bw, bh, bs, usual }, w) {
  return (k, c) => {
    const x = Math.max(0, Math.min(bw - 1, (k % w + 0.5) / bs - 0.5));
    const y = Math.max(0, Math.min(bh - 1, (Math.floor(k / w) + 0.5) / bs - 0.5));
    const [x0, y0] = [Math.floor(x), Math.floor(y)];
    const at = (i, j) => {
      const v = blocks[(Math.min(bh - 1, j) * bw + Math.min(bw - 1, i)) * 3 + c];
      return Number.isNaN(v) ? usual[c] : v;
    };
    return (at(x0, y0) * (1 - x + x0) + at(x0 + 1, y0) * (x - x0)) * (1 - y + y0) + (at(x0, y0 + 1) * (1 - x + x0) + at(x0 + 1, y0 + 1) * (x - x0)) * (y - y0);
  };
}

/**
 * Things lying flat on the floor (`found.things`; its `dark` are floorThings') leave `floor` and `pieceFloor`. And:
 * `found.pieceFloor` and `found.rise` (flat bits low down that join the floor without a step, in pieces and not) hold
 * the floor the scan bent up, but also a blanket or clothes lying flat. Those do not look like the floor near them:
 * each such triangle whose photo colour, seen from above, is unlike the old floor's colour nearby leaves `pieceFloor`;
 * each floor-like one of `rise` joins `floor`.
 * `draw(mask)` gives [chunks, masks] to draw a per-chunk triangle mask of `chunks` with (each chunk with its
 * `texture`); the same chunks when they carry their textures. Changes `found` in place, once; false when the pictures
 * could not be made (try again later).
 */
export const keepFloorLikePieceFloor = (...args) => finish(keepFloorLikePieceFloorSteps(...args));

/** The same in steps, a picture each: it draws the scan's floor a few times and reads it back. */
export function* keepFloorLikePieceFloorSteps(renderer, chunks, found, polygon, draw = mask => [chunks, mask]) {
  if (found.colourChecked) return true;
  const rises = found.pieceFloor.map((m, ci) => {
    const more = found.rise?.[ci];
    const out = new Uint8Array(m.length);
    for (let t = 0; t < m.length; t++) out[t] = m[t] || more?.[t] ? 1 : 0;
    return out;
  });
  const low = found.floor.map((m, ci) => m.map((v, t) => v || rises[ci][t]));
  const lowPicture = topDownPicture(renderer, ...draw(low), polygon);
  yield;
  let floorPicture = lowPicture && topDownPicture(renderer, ...draw(found.floor), polygon);
  yield;
  let colours = floorPicture && floorColourBlocks(floorPicture);
  if (!colours) return false;
  const { w, h, minX, minZ, sizeX, sizeZ } = floorPicture;
  const things = thingsOnFloor(lowPicture, colours.usual);
  const { rise: over, tall } = yield* liesLow(chunks, found.height, lowPicture);
  things.dark = yield* floorThings({ ...lowPicture, size: lowPicture.texel }, blocksAt(colours, w), over, tall);
  let lying = 0;
  chunks.forEach((chunk, ci) => {
    const P = chunk.positions;
    const I = chunk.indices;
    for (let t = 0; t < low[ci].length; t++) {
      if (!low[ci][t]) continue;
      const x = (P[I[t * 3] * 3] + P[I[t * 3 + 1] * 3] + P[I[t * 3 + 2] * 3]) / 3;
      const z = (P[I[t * 3] * 3 + 2] + P[I[t * 3 + 1] * 3 + 2] + P[I[t * 3 + 2] * 3 + 2]) / 3;
      const i = Math.floor((x - minX) / sizeX * w);
      const j = h - 1 - Math.floor((z - minZ) / sizeZ * h);
      if (i < 0 || j < 0 || i >= w || j >= h || !(things.dark?.[j * w + i] || things.cells[Math.floor(j / things.bs) * things.w + Math.floor(i / things.bs)])) continue;
      found.floor[ci][t] = found.pieceFloor[ci][t] = rises[ci][t] = 0;
      if (found.rise?.[ci]) found.rise[ci][t] = 0;
      lying++;
    }
  });
  found.things = things;
  found.stats.lying = lying;
  yield;
  if (lying) {
    // the floor's own colours, without the things
    floorPicture = topDownPicture(renderer, ...draw(found.floor), polygon) || floorPicture;
    colours = floorColourBlocks(floorPicture) || colours;
    yield;
  }
  const risePicture = rises.some(m => m.some(v => v)) && topDownPicture(renderer, ...draw(rises), polygon);
  if (!risePicture) {
    found.topAt = undefined;
    found.colourChecked = true;
    return true;
  }
  yield;
  const { blocks, bw, bh, bs, usual } = colours;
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

/** Shade under standing things is worked out on squares this wide (m). */
const SHADE_CELL = 0.03;

/**
 * The shade standing things throw on the floor round their feet: dark and narrow where they touch it, wide and faint
 * under what stands higher. `skips`: per-chunk masks (1 or null) of triangles that throw none (the floor itself, pieces
 * moved away or stored: a moved piece brings its own shadow). `ground` is the floor's height.
 * Returns { texture, box } (red: 1 = no shade) like the light map.
 */
export function buildFloorShade(chunks, skips, polygon, ground) {
  const xs = polygon.map(p => p.x);
  const zs = polygon.map(p => p.z);
  const minX = Math.min(...xs) - 0.1;
  const minZ = Math.min(...zs) - 0.1;
  const sizeX = Math.max(...xs) + 0.1 - minX;
  const sizeZ = Math.max(...zs) + 0.1 - minZ;
  const cell = Math.max(SHADE_CELL, Math.max(sizeX, sizeZ) / 400);
  const w = Math.max(8, Math.ceil(sizeX / cell));
  const h = Math.max(8, Math.ceil(sizeZ / cell));
  const touching = new Float32Array(w * h);
  const above = new Float32Array(w * h);
  chunks.forEach((chunk, ci) => {
    const P = chunk.positions;
    const I = chunk.indices;
    const off = skips.map(mask => mask[ci]).filter(Boolean);
    for (let t = 0; t < I.length / 3; t++) {
      if (off.some(mask => mask[t])) continue;
      const a = I[t * 3] * 3;
      const b = I[t * 3 + 1] * 3;
      const c = I[t * 3 + 2] * 3;
      const y = (P[a + 1] + P[b + 1] + P[c + 1]) / 3 - ground;
      if (y < 0.02 || y > 0.9) continue;
      // the scan's triangles are about a cell wide: the middle and the corners cover them
      for (let k = 0; k < 4; k++) {
        const v = k === 0 ? a : k === 1 ? b : c;
        const x = k === 3 ? (P[a] + P[b] + P[c]) / 3 : P[v];
        const z = k === 3 ? (P[a + 2] + P[b + 2] + P[c + 2]) / 3 : P[v + 2];
        const i = Math.floor((x - minX) / cell);
        const r = Math.floor((z - minZ) / cell);
        if (i < 0 || r < 0 || i >= w || r >= h) continue;
        const o = r * w + i;
        if (y < 0.14) touching[o] = 1;
        above[o] = Math.max(above[o], 1 - y / 0.9);
      }
    }
  });
  const near = Math.max(1, Math.round(0.045 / cell));
  const far = Math.max(1, Math.round(0.14 / cell));
  const narrow = boxBlur(boxBlur(touching, w, h, near), w, h, near);
  const wide = boxBlur(boxBlur(above, w, h, far), w, h, far);
  const data = new Uint8Array(w * h * 4);
  for (let k = 0; k < w * h; k++) {
    const shade = (1 - 0.42 * Math.min(1, narrow[k] * 1.3)) * (1 - 0.38 * Math.min(1, wide[k] * 1.4));
    data[k * 4] = data[k * 4 + 1] = data[k * 4 + 2] = Math.round(255 * shade);
    data[k * 4 + 3] = 255;
  }
  return { texture: smoothTexture(data, w, h), box: new THREE.Vector4(minX, minZ, w * cell, h * cell) };
}

function smoothTexture(data, w, h) {
  const texture = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

/**
 * The scan's walls, windows and ceiling, for buildRoomMirror: every triangle in none of the `skips` (the floor, the
 * pieces).
 */
export function roomOnly(chunks, skips) {
  return chunks.map((chunk, ci) => {
    const off = skips.map(mask => mask[ci]).filter(Boolean);
    return Uint8Array.from({ length: chunk.indices.length / 3 }, (_, t) => (off.some(mask => mask[t]) ? 0 : 1));
  });
}

/**
 * How a floor is laid in this room: along its longest wall, the first row starting in that wall's corner.
 * { angle: turns the room so that wall runs along +x, x, z: the corner, size: the room's box (min/max) seen that way }
 */
export function floorLay(polygon) {
  let best = 0;
  let lay = { angle: 0, x: polygon[0]?.x || 0, z: polygon[0]?.z || 0 };
  polygon.forEach((a, i) => {
    const b = polygon[(i + 1) % polygon.length];
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    if (length > best + 0.01) {
      best = length;
      lay = { angle: Math.atan2(-(b.z - a.z), b.x - a.x), x: a.x, z: a.z };
    }
  });
  const c = Math.cos(lay.angle);
  const s = Math.sin(lay.angle);
  const along = polygon.map(p => c * p.x - s * p.z);
  const across = polygon.map(p => s * p.x + c * p.z);
  lay.box = new THREE.Vector4(Math.min(...along), Math.min(...across), Math.max(...along), Math.max(...across));
  return lay;
}

const MIRROR_SIZE = 128;

// Everything above the floor as seen from one point on it, in a disc: straight up in the middle, the horizon at the rim
const MIRROR_VERTEX = `
precision highp float;
attribute vec3 aVertGain;
uniform vec3 uFrom;
varying vec2 vUv;
varying vec3 vVertGain;
void main() {
  vUv = uv;
  vVertGain = aVertGain;
  vec3 d = position - uFrom;
  float far = length(d);
  d /= max(far, 0.001);
  gl_Position = vec4(d.xz / (1.0 + max(d.y, -0.2)), far / 15.0 - 1.0, 1.0);
}
`;

/**
 * What the new floor mirrors: the scanned walls, windows and ceiling (`masks[ci][t]` = 1; leave the furniture out, it
 * can be moved), as seen from the middle of the floor, softened as a satin tile does. Gaps take the colour round them.
 * Returns { texture, from: Vector3, height } or null where it cannot be drawn.
 */
export function buildRoomMirror(renderer, chunks, masks, polygon, ground, height) {
  const from = new THREE.Vector3(0, ground, 0);
  for (const p of polygon) {
    from.x += p.x / polygon.length;
    from.z += p.z / polygon.length;
  }
  const n = MIRROR_SIZE;
  const pixels = drawScan(renderer, chunks, masks, n, n, new THREE.Camera(), MIRROR_VERTEX, { uFrom: { value: from } });
  if (!pixels) return null;
  const known = new Float32Array(n * n);
  let count = 0;
  for (let k = 0; k < n * n; k++) if (pixels[k * 4 + 3] > 127) count += known[k] = 1;
  if (count < 0.1 * n * n) return null;
  const data = new Uint8Array(n * n * 4).fill(255);
  // three widths of blur: the narrowest that saw anything there decides
  const weights = [2, 7, 24].map(r => [r, boxBlur(boxBlur(known, n, n, r), n, n, r)]);
  for (let c = 0; c < 3; c++) {
    const plane = new Float32Array(n * n);
    let mean = 0;
    for (let k = 0; k < n * n; k++) if (known[k]) mean += plane[k] = pixels[k * 4 + c];
    mean /= count;
    const blurred = weights.map(([r]) => boxBlur(boxBlur(plane, n, n, r), n, n, r));
    for (let k = 0; k < n * n; k++) {
      let v = mean;
      for (let q = weights.length - 1; q >= 0; q--) {
        const got = weights[q][1][k];
        if (got > 0.001) v += (blurred[q][k] / got - v) * Math.min(1, got * 3);
      }
      data[k * 4 + c] = Math.round(Math.max(0, Math.min(255, v)));
    }
  }
  return { texture: smoothTexture(data, n, n), from, height };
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
uniform sampler2D uShade;
uniform sampler2D uMirror;
uniform vec3 uTarget;
uniform vec3 uRef;
uniform float uContrast;
uniform float uScale;
uniform float uRot;
uniform vec2 uStart;
uniform float uTiles;
uniform float uTileSize;
uniform float uFlipY;
uniform vec4 uLightBox;
uniform float uHasLight;
uniform vec4 uShadeBox;
uniform float uHasShade;
uniform float uHasMirror;
uniform vec3 uMirrorFrom;
uniform float uLayAngle;
uniform vec4 uRoomBox;
uniform float uRoomTop;
uniform float uExposure;
uniform float uGloss;
uniform float uRelief;
varying vec3 vWorld;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = p - i;
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}

vec2 turned(vec2 v, float a) {
  float c = cos(a);
  float s = sin(a);
  return vec2(c * v.x - s * v.y, s * v.x + c * v.y);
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
  vec2 p = turned(vWorld.xz - uStart, uRot);
  vec2 px = dFdx(p);
  vec2 py = dFdy(p);
  float pixel = max(length(px), length(py));   // metres of floor in one screen pixel
  vec2 uv;
  vec2 ux;
  vec2 uy;
  float grout = 0.0;
  float tone = 1.0;
  vec2 tilt = vec2(0.0);
  if (uTiles > 0.5) {
    vec2 cell = floor(p / uTileSize);
    vec2 local = p / uTileSize - cell;
    vec4 r = slab(floor(hash(cell) * 8.0));
    float size = 0.185;
    vec2 at = vec2(r.x + hash(cell + 17.0) * max(0.0, r.z - r.x - size), r.y + hash(cell + 31.0) * max(0.0, r.w - r.y - size));
    float turn = floor(hash(cell + 7.0) * 4.0);
    vec2 q = local;
    if (turn > 0.5) q = vec2(q.y, 1.0 - q.x);
    if (turn > 1.5) q = vec2(q.y, 1.0 - q.x);
    if (turn > 2.5) q = vec2(q.y, 1.0 - q.x);
    uv = at + q * size;
    uv.y = mix(uv.y, 1.0 - uv.y, uFlipY);
    // (the step from tile to tile is no detail: the picture's sharpness follows the floor, not the jump)
    ux = px * size / uTileSize;
    uy = py * size / uTileSize;
    // no two tiles fired alike, and clouds and fine grain in the stone (gone before they would shimmer)
    vec2 m = q * uTileSize + cell * 3.7;
    float clouds = noise(m * 5.0) * 0.6 + noise(m * 13.0) * 0.4 - 0.5;
    // (three sizes, each turned its own way, or the noise's own squares show as a weave)
    float grain = (noise(turned(m, 0.6) * 90.0) * 0.4 + noise(turned(m, 1.9) * 233.0) * 0.35 + noise(turned(m, 2.7) * 517.0) * 0.25 - 0.5) * (1.0 - smoothstep(0.001, 0.004, pixel));
    tone = 1.0 + (hash(cell + 3.0) - 0.5) * 0.075 + clouds * 0.10 + grain * 0.07;
    // 3 mm joints; far away, where a joint is thinner than a pixel, they fade instead of breaking up
    vec2 edgeM = min(local, 1.0 - local) * uTileSize;
    float edge = min(edgeM.x, edgeM.y);
    float soft = max(pixel, 0.0005);
    grout = (1.0 - smoothstep(0.0015 - soft * 0.5, 0.0015 + soft * 0.5, edge)) * min(1.0, 0.003 / soft + 0.25);
    // rounded edges, and tiles never lie perfectly level with each other
    vec2 rim = (1.0 - smoothstep(0.0015, 0.0055, edgeM)) * (1.0 - smoothstep(0.002, 0.006, pixel));
    tilt = rim * sign(local - 0.5) * 0.35 + (vec2(hash(cell + 41.0), hash(cell + 53.0)) - 0.5) * 0.012;
  } else {
    uv = p * uScale;
    ux = px * uScale;
    uy = py * uScale;
  }
  vec3 diff = texture2DGradEXT(uDiff, uv, ux, uy).rgb;
  vec3 share = max(diff / uRef, vec3(0.001));
  // (grey stone keeps the picture's light and dark, little of its yellow)
  if (uTiles > 0.5) share = mix(vec3(dot(share, vec3(0.333))), share, 0.3);
  vec3 albedo = uTarget * pow(share, vec3(uContrast)) * tone;
  // grain and edges in relief, lit from one side
  vec3 n = texture2DGradEXT(uNormal, uv, ux, uy).xyz * 2.0 - 1.0;
  albedo *= 1.0 + uRelief * dot(n.xy, vec2(0.55, 0.45)) + dot(tilt, vec2(0.30, 0.24));
  albedo = mix(albedo, uTarget * vec3(0.60, 0.585, 0.56), grout);
  float light = 1.0;
  if (uHasLight > 0.5) light = texture2D(uLight, clamp((vWorld.xz - uLightBox.xy) / uLightBox.zw, 0.0, 1.0)).r * 2.0;
  float shade = 1.0;
  if (uHasShade > 0.5) shade = texture2D(uShade, clamp((vWorld.xz - uShadeBox.xy) / uShadeBox.zw, 0.0, 1.0)).r;
  vec3 col = clamp(albedo * light * shade * uExposure, 0.0, 1.0);

  // the room mirrored in it: faint looking down, strong at a low view, softer on rough parts, none in the joints
  vec3 view = normalize(cameraPosition - vWorld);
  float smoothness = 1.0 - texture2DGradEXT(uRough, uv, ux, uy).r;
  float fres = 0.04 + 0.96 * pow(1.0 - clamp(view.y, 0.0, 1.0), 5.0);
  float amount = fres * uGloss * (0.55 + 0.9 * smoothness) * (1.0 - grout) * mix(0.35, 1.0, shade);
  if (uHasMirror > 0.5) {
    vec2 bump = turned(tilt * 0.25 + n.xy * 0.02, -uRot);
    vec3 ray = reflect(-view, normalize(vec3(bump.x, 1.0, bump.y)));
    ray.y = max(ray.y, 0.02);
    // where it meets the room's walls or ceiling (the room as a box along its longest wall)
    vec2 at = clamp(turned(vWorld.xz, uLayAngle), uRoomBox.xy + 0.02, uRoomBox.zw - 0.02);
    vec2 dir = turned(ray.xz, uLayAngle);
    dir = mix(vec2(-1.0), vec2(1.0), step(0.0, dir)) * max(abs(dir), vec2(0.0001));
    vec2 reach = (mix(uRoomBox.xy, uRoomBox.zw, step(0.0, dir)) - at) / dir;
    float t = min(min(reach.x, reach.y), uRoomTop / ray.y);
    vec3 hit = vec3(turned(at + dir * t, -uLayAngle), ray.y * t).xzy - vec3(uMirrorFrom.x, 0.0, uMirrorFrom.z);
    hit = normalize(hit);
    vec3 seen = texture2D(uMirror, hit.xz / (1.0 + hit.y) * 0.5 + 0.5).rgb;
    // added as light, not as paint; a window is far brighter than the photo's white
    vec3 glow = seen * seen * (1.0 + 3.0 * smoothstep(0.8, 1.0, dot(seen, vec3(0.299, 0.587, 0.114))));
    col = sqrt(col * col * (1.0 - min(amount, 0.9)) + glow * amount);
  } else {
    col += vec3(amount * smoothness * min(light, 1.2) * 0.32);
  }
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
 * of buildFloorLightMap (or null), `exposure` from scanExposure, `lay` from floorLay (the floor follows the walls),
 * `shade` from buildFloorShade and `mirror` from buildRoomMirror (each may be missing).
 */
export function createScanFloorMaterial(floorMaterial, maps, kind, light, exposure, { lay = null, shade = null, mirror = null } = {}) {
  const tiles = kind === 'tile';
  const vinyl = floorMaterial.kind === 'vinyl';
  const metres = tiles ? 1 : vinyl ? 1.6 : 1.7;
  const rot = (floorMaterial.rotation || 0) * Math.PI / 180 + (tiles ? 0 : Math.PI / 2) + (lay?.angle || 0);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uDiff: { value: maps.diffRaw || maps.diff },
      uNormal: { value: maps.normal },
      uRough: { value: maps.roughness },
      uLight: { value: light?.texture || null },
      uTarget: { value: srgbOf(floorMaterial.color) },
      uRef: { value: PICTURE_MEAN[tiles ? 'tile' : 'wood'] },
      uContrast: { value: tiles ? 0.8 : vinyl ? 0.7 : 1.0 },
      uScale: { value: 1 / metres },
      uRot: { value: rot },
      uStart: { value: new THREE.Vector2(lay?.x || 0, lay?.z || 0) },
      uTiles: { value: tiles ? 1 : 0 },
      uTileSize: { value: Math.max(0.2, Math.min(1.2, floorMaterial.tileSize || 0.6)) },
      uFlipY: { value: (maps.diffRaw || maps.diff).flipY ? 1 : 0 },
      uLightBox: { value: light?.box || new THREE.Vector4(0, 0, 1, 1) },
      uHasLight: { value: light ? 1 : 0 },
      uShade: { value: shade?.texture || null },
      uShadeBox: { value: shade?.box || new THREE.Vector4(0, 0, 1, 1) },
      uHasShade: { value: shade ? 1 : 0 },
      uMirror: { value: mirror?.texture || null },
      uMirrorFrom: { value: mirror?.from || new THREE.Vector3() },
      uHasMirror: { value: mirror && lay ? 1 : 0 },
      uLayAngle: { value: lay?.angle || 0 },
      uRoomBox: { value: lay?.box || new THREE.Vector4(0, 0, 1, 1) },
      uRoomTop: { value: mirror?.height || 2.5 },
      uExposure: { value: exposure },
      uGloss: { value: tiles ? 1.0 : vinyl ? 0.6 : 0.45 },
      uRelief: { value: tiles ? 0.2 : vinyl ? 0.08 : 0.22 }
    },
    vertexShader: FLOOR_VERTEX,
    fragmentShader: FLOOR_FRAGMENT
  });
  // the pictures and light map belong to the viewer, not to this floor
  mat.userData = { sharedMap: true };
  return mat;
}

/** A surface this level and this high over the floor (m), on a piece lower than STAND_TALL, is a box's or board's top. */
const LEVEL_TOP_NORMAL_Y = 0.85;
const LEVEL_TOP_M = 0.06;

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
 *   `topAt(x, z)` is `scanFloorTop`'s and `ground(x, z)` the room's floor height. A `low` piece keeps its level top
 *   (a box, a board): floor the scan bent up slopes.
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
  const at = P.array;
  // (no floor lies higher than this, so what does is not on it: most of the piece)
  const high = floor ? (floor.topAt.highest ?? Infinity) + 0.02 : 0;
  for (let t = 0; t < n; t++) {
    const a = I ? I[t * 3] : t * 3;
    const b = I ? I[t * 3 + 1] : t * 3 + 1;
    const c = I ? I[t * 3 + 2] : t * 3 + 2;
    const ay = at[a * 3 + 1];
    const by = at[b * 3 + 1];
    const cy = at[c * 3 + 1];
    const under = ay < top && by < top && cy < top;
    if (!under && (!e || e[1] * at[a * 3] + e[5] * ay + e[9] * at[a * 3 + 2] + e[13] >= high)) {
      keep.push(a, b, c);
      continue;
    }
    const ux = at[b * 3] - at[a * 3];
    const uy = by - ay;
    const uz = at[b * 3 + 2] - at[a * 3 + 2];
    const vx = at[c * 3] - at[a * 3];
    const vy = cy - ay;
    const vz = at[c * 3 + 2] - at[a * 3 + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    // the closed bottom faces down (drawn from both sides, it shows from above where it reaches past the piece)
    if (len > 1e-12 && ny / len < -0.6 && under) continue;
    if (e) {
      let onFloor = true;
      let risen = false;
      let raised = floor.low && len > 1e-12 && ny / len > LEVEL_TOP_NORMAL_Y;
      for (const v of [a, b, c]) {
        const x = at[v * 3];
        const y = at[v * 3 + 1];
        const z = at[v * 3 + 2];
        corner[0] = e[0] * x + e[4] * y + e[8] * z + e[12];
        corner[1] = e[1] * x + e[5] * y + e[9] * z + e[13];
        corner[2] = e[2] * x + e[6] * y + e[10] * z + e[14];
        const floorTop = floor.topAt(corner[0], corner[2]);
        if (!(Math.abs(corner[1] - floorTop) < 0.02)) {
          onFloor = false;
          break;
        }
        const ground = floor.ground(corner[0], corner[2]);
        if (floorTop - ground > 0.03) risen = true;
        if (corner[1] - ground < LEVEL_TOP_M) raised = false;
      }
      if (onFloor && risen && !raised) continue;
    }
    keep.push(a, b, c);
  }
  let out = geometry;
  if (keep.length < n * 3) {
    out = new THREE.BufferGeometry();
    for (const name of Object.keys(geometry.attributes)) out.setAttribute(name, geometry.attributes[name]);
    out.boundingSphere = geometry.boundingSphere;
    out.setIndex(P.count > 65535 ? new THREE.BufferAttribute(Uint32Array.from(keep), 1) : new THREE.BufferAttribute(Uint16Array.from(keep), 1));
  }
  byBase.set(key, out);
  return out;
}

/** The room's own scan (no piece) that goes on upright at least this high over the floor (m) is a wall, not a crumb. */
const WALL_FOOT_TOP = 0.16;

/** Marks in `data`'s green the cells where the room's own scan goes on upwards: a strip of wall not in the outline. */
function* markWallFeet(data, bw, bh, cellAt, chunks, found) {
  const mark = (chunk, ci) => {
    const P = chunk.positions;
    const I = chunk.indices;
    for (let t = 0; t < I.length / 3; t++) {
      if (found.floor[ci][t] || found.excluded?.[ci]?.[t]) continue;
      const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
      const top = Math.max(P[a + 1], P[b + 1], P[c + 1]);
      const foot = Math.min(P[a + 1], P[b + 1], P[c + 1]);
      if (foot > 0.6 || top - found.height(P[a], P[a + 2]) < WALL_FOOT_TOP) continue;
      const steps = Math.min(40, Math.max(1, Math.ceil(Math.max(Math.hypot(P[b] - P[a], P[b + 2] - P[a + 2]), Math.hypot(P[c] - P[a], P[c + 2] - P[a + 2])) / 0.02)));
      for (let i = 0; i <= steps; i++) {
        for (let j = 0; j <= steps - i; j++) {
          const [cx, cy] = cellAt(P[a] + ((P[b] - P[a]) * i + (P[c] - P[a]) * j) / steps, P[a + 2] + ((P[b + 2] - P[a + 2]) * i + (P[c + 2] - P[a + 2]) * j) / steps);
          for (let y = Math.max(0, cy - 1); y <= Math.min(bh - 1, cy + 1); y++) for (let x = Math.max(0, cx - 1); x <= Math.min(bw - 1, cx + 1); x++) data[(y * bw + x) * 4 + 1] = 255;
        }
      }
    }
  };
  for (let ci = 0; ci < chunks.length; ci++) {
    mark(chunks[ci], ci);
    if (ci % 24 === 23) yield;
  }
}

/**
 * What the old floor looked like and how high it lay, across the room, to take it off the furniture (`cutOldFloor`):
 * { texture (red: a thing lies there; green: a wall's foot; blue: a dark thin thing lies there, on floor this bright; alpha: its height), level (the new floor's height), box, scale, usual (its usual colour) } or null where it cannot be told. `draw` as in
 * `keepFloorLikePieceFloor`.
 */
export const buildFloorCut = (...args) => finish(buildFloorCutSteps(...args));

/** The same in steps. */
export function* buildFloorCutSteps(renderer, chunks, found, polygon, draw = mask => [chunks, mask]) {
  const picture = topDownPicture(renderer, ...draw(found.floor), polygon);
  yield;
  const colours = picture && floorColourBlocks(picture);
  if (!colours) return null;
  const { usual } = colours;
  const { w, h, minX, minZ, sizeX, sizeZ } = picture;
  const things = found.things;
  const bs = things?.bs || Math.max(1, Math.round(THING_CELL / picture.texel));
  const bw = Math.ceil(w / bs);
  const bh = Math.ceil(h / bs);
  const data = new Uint8Array(bw * bh * 4);
  const floorAt = blocksAt(colours, w);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const i = by * bw + bx;
      data[i * 4] = things?.cells[i] ? 255 : 0;
      for (let k = by * bs * w; things?.dark && k < Math.min(h, (by + 1) * bs) * w; k += w) {
        for (let n = bx * bs; n < Math.min(w, (bx + 1) * bs); n++) if (things.dark[k + n]) data[i * 4 + 2] = Math.max(8, 0.299 * floorAt(k + n, 0) + 0.587 * floorAt(k + n, 1) + 0.114 * floorAt(k + n, 2));
      }
      const x = minX + Math.min(1, (bx + 0.5) * bs / w) * sizeX;
      const z = minZ + (1 - Math.min(1, (by + 0.5) * bs / h)) * sizeZ;
      data[i * 4 + 3] = Math.max(0, Math.min(255, Math.round((found.height(x, z) + 0.1) / 0.2 * 255)));
    }
  }
  yield* markWallFeet(data, bw, bh, (x, z) => [Math.floor((x - minX) / sizeX * w / bs), Math.floor((1 - (z - minZ) / sizeZ) * h / bs)], chunks, found);
  const texture = new THREE.DataTexture(data, bw, bh, THREE.RGBAFormat);
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  const walls = polygon.length > CUT_WALLS ? null : Array.from({ length: CUT_WALLS }, (_, i) => {
    const p = polygon[i % polygon.length];
    const q = polygon[(i + 1) % polygon.length];
    return new THREE.Vector4(p.x, p.z, q.x, q.z);
  });
  const cut = { texture, level: found.typical, walls, own: new Map(), box: new THREE.Vector4(minX, minZ, sizeX, sizeZ), scale: new THREE.Vector2(w / bs / bw, h / bs / bh), usual: new THREE.Vector3(...usual).divideScalar(255) };
  // how the old floor's colours spread over the room (its joints, veins and coloured light)
  const spread = new Float32Array(TONE_BINS * TONE_BINS);
  for (let i = 0; i < picture.pixels.length; i += 4) {
    if (picture.pixels[i + 3] < 128) continue;
    const at = toneOf(picture.pixels[i], picture.pixels[i + 1], picture.pixels[i + 2], usual);
    // (what else was taken for floor, a mat or clothes lying flat, is of far other colours)
    if (at.light > 0.25 && !at.far) spread[at.v * TONE_BINS + at.u] += 1;
  }
  cut.spread = share1(boxBlur(boxBlur(spread, TONE_BINS, TONE_BINS, 2), TONE_BINS, TONE_BINS, 2));
  cut.any = { odds: oldFloorOdds(cut, null), stands: standsTexture(new Uint8Array(1), 1), box: new THREE.Vector4(0, 0, 1, 1), tall: false };
  texture.addEventListener('dispose', () => {
    for (const own of [cut.any, ...cut.own.values()]) {
      own.odds.dispose();
      own.stands.dispose();
    }
  });
  return cut;
}

/** Colours as the old floor's cut sees them: tint (red and blue share, against the floor's usual) in TONE_BINS squared
 * steps of TONE_STEP, and brightness against the floor's in LIGHT_BINS half-doublings from 1/8. */
const TONE_BINS = 32;
const TONE_STEP = 0.00625;
/** Further off the floor's usual tint than this is never floor. */
const TONE_FAR = 0.085;
const LIGHT_BINS = 8;

function toneOf(red, green, blue, usual) {
  const total = red + green + blue + 3;
  const floor = usual[0] + usual[1] + usual[2] + 3;
  const red1 = (red + 1) / total - (usual[0] + 1) / floor;
  const blue1 = (blue + 1) / total - (usual[2] + 1) / floor;
  const bin = d => Math.max(0, Math.min(TONE_BINS - 1, Math.floor(d / TONE_STEP + TONE_BINS / 2)));
  const luma = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b + 1;
  const light = luma(red, green, blue) / luma(...usual);
  return {
    u: bin(red1),
    v: bin(blue1),
    far: Math.max(Math.abs(red1), Math.abs(blue1)) > TONE_FAR,
    light,
    l: Math.max(0, Math.min(LIGHT_BINS - 1, Math.floor((Math.log2(light) + 3) * 2)))
  };
}

function share1(values) {
  let sum = 0;
  for (const v of values) sum += v;
  return sum > 0 ? values.map(v => v / sum) : values;
}

/** How likely each colour is the old floor rather than the piece (`own`: its colours' spread, tint by brightness, or
 * null) in the red, rather than anything else in the green: one tint square per brightness, side by side. */
function oldFloorOdds(cut, own) {
  const data = new Uint8Array(TONE_BINS * LIGHT_BINS * TONE_BINS * 4);
  let peak = 0;
  for (const v of cut.spread) peak = Math.max(peak, v);
  for (let l = 0; l < LIGHT_BINS; l++) {
    for (let i = 0; i < TONE_BINS * TONE_BINS; i++) {
      const floor = cut.spread[i] / LIGHT_BINS;
      const other = ODDS_OTHER * peak / LIGHT_BINS;
      const o = (Math.floor(i / TONE_BINS) * TONE_BINS * LIGHT_BINS + l * TONE_BINS + i % TONE_BINS) * 4;
      data[o] = Math.round(floor / (floor + (own ? own[l * TONE_BINS * TONE_BINS + i] : 0) + other) * 255);
      data[o + 1] = Math.round(floor / (floor + other) * 255);
      data[o + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, TONE_BINS * LIGHT_BINS, TONE_BINS, THREE.RGBAFormat);
  texture.needsUpdate = true;
  return texture;
}

const STAND_CELLS = 64;
const STAND_HIGH = 0.22;
const STAND_STEPS = 5;
/** A piece this tall (m) is furniture on feet, not clothes or a bag lying there. */
export const STAND_TALL = 0.35;
/** One this tall (m) is a shelf or a cabinet, not a chair or a desk with floor under it. */
const SHELF_TALL = 1.6;
/** and so much of it pale like a floor in shade, that pale bits at its feet may well be its own. */
const STAND_PALE = 0.25;

function standsTexture(cells, n) {
  const data = new Uint8Array(n * n * 4);
  cells.forEach((v, i) => data.fill(v ? 255 : 0, i * 4, i * 4 + 4));
  const texture = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/** A piece that stands along this much of its outline is closed at the foot (a cabinet, a shelf). */
const STAND_CLOSED = 0.54;

/** Fills the outline of a piece closed at the foot: all inside is the piece. Between the feet of a chair or a desk lies floor. */
function fillClosed(cells) {
  const n = STAND_CELLS;
  const at = [];
  cells.forEach((v, i) => { if (v) at.push([i % n, Math.floor(i / n)]); });
  if (at.length < 3) return;
  const turn = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  at.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = points => {
    const line = [];
    for (const q of points) {
      while (line.length > 1 && turn(line[line.length - 2], line[line.length - 1], q) <= 0) line.pop();
      line.push(q);
    }
    return line.slice(0, -1);
  };
  const hull = [...half(at), ...half(at.reverse())];
  let all = 0;
  let stood = 0;
  hull.forEach((a, i) => {
    const b = hull[(i + 1) % hull.length];
    const steps = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1])));
    for (let k = 0; k < steps; k++) {
      const x = Math.round(a[0] + (b[0] - a[0]) * k / steps);
      const z = Math.round(a[1] + (b[1] - a[1]) * k / steps);
      all++;
      let near = false;
      for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) if (x + dx >= 0 && z + dz >= 0 && x + dx < n && z + dz < n && cells[(z + dz) * n + x + dx]) near = true;
      if (near) stood++;
    }
  });
  if (stood < STAND_CLOSED * all) return;
  for (let i = 0; i < cells.length; i++) {
    const q = [i % n, Math.floor(i / n)];
    if (hull.every((a, k) => turn(a, hull[(k + 1) % hull.length], q) >= 0)) cells[i] = 1;
  }
}

/**
 * Where a piece stands, from above: the spots where it goes on upright over `low` without a gap (a cabinet's front, a leg),
 * so its foot there is the piece; a skirt of floor has nothing, or only a seat's edge, over it. { stands, box }
 */
function pieceStands(chunks, mask, low, height) {
  const high = Math.min(STAND_HIGH, (height - low) * 0.8);
  const spots = [];
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  chunks.forEach((chunk, ci) => {
    const P = chunk.positions;
    for (let t = 0; mask[ci] && t < mask[ci].length; t++) {
      if (!mask[ci][t]) continue;
      const [a, b, c] = [0, 1, 2].map(k => { const v = chunk.indices[t * 3 + k] * 3; return [P[v], P[v + 1], P[v + 2]]; });
      for (const q of [a, b, c]) {
        box[0] = Math.min(box[0], q[0]);
        box[1] = Math.min(box[1], q[2]);
        box[2] = Math.max(box[2], q[0]);
        box[3] = Math.max(box[3], q[2]);
      }
      if (Math.max(a[1], b[1], c[1]) < low || Math.min(a[1], b[1], c[1]) > low + high) continue;
      const u = b.map((v, k) => v - a[k]);
      const w = c.map((v, k) => v - a[k]);
      const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      if (Math.abs(n[1]) > 0.5 * Math.hypot(...n)) continue;
      const steps = Math.min(40, Math.max(1, Math.ceil(Math.max(Math.hypot(...u), Math.hypot(...w)) / 0.015)));
      for (let i = 0; i <= steps; i++) {
        for (let j = 0; j <= steps - i; j++) {
          const y = a[1] + (u[1] * i + w[1] * j) / steps;
          if (y >= low && y < low + high) spots.push(a[0] + (u[0] * i + w[0] * j) / steps, a[2] + (u[2] * i + w[2] * j) / steps, Math.floor((y - low) / high * STAND_STEPS));
        }
      }
    }
  });
  if (!(box[2] > box[0])) return { stands: standsTexture(new Uint8Array(1), 1), box: new THREE.Vector4(0, 0, 1, 1) };
  const size = Math.max(box[2] - box[0], box[3] - box[1]) + 0.1;
  const x0 = box[0] - 0.05;
  const z0 = box[1] - 0.05;
  const cells = new Uint8Array(STAND_CELLS * STAND_CELLS);
  // (the model's surface lies up to a cm or two off the scan's)
  const reach = Math.max(1, Math.round(0.018 / size * STAND_CELLS));
  for (let i = 0; i < spots.length; i += 3) {
    const cx = Math.floor((spots[i] - x0) / size * STAND_CELLS);
    const cz = Math.floor((spots[i + 1] - z0) / size * STAND_CELLS);
    for (let dz = -reach; dz <= reach; dz++) for (let dx = -reach; dx <= reach; dx++) {
      if (cx + dx >= 0 && cz + dz >= 0 && cx + dx < STAND_CELLS && cz + dz < STAND_CELLS) cells[(cz + dz) * STAND_CELLS + cx + dx] |= 1 << spots[i + 2];
    }
  }
  // (seen at all heights but one)
  for (let i = 0; i < cells.length; i++) {
    let seen = 0;
    for (let k = 0; k < STAND_STEPS; k++) seen += cells[i] >> k & 1;
    cells[i] = seen >= STAND_STEPS - 1 ? 1 : 0;
  }
  fillClosed(cells);
  return { stands: standsTexture(cells, STAND_CELLS), box: new THREE.Vector4(x0, z0, size, size) };
}
/** A colour seen this much less often than the floor's usual one is as likely something else. */
const ODDS_OTHER = 0.05;

const CUT_WALLS = 32;
/** Against the floor round it, a dark thing lying there is darker than this. */
const DARK_THING = 0.78;
const CUT_VERTEX_HEAD = `uniform mat4 uCutToScan;
uniform sampler2D uCutFloor;
uniform vec4 uCutBox;
uniform vec2 uCutScale;
uniform float uCutLevel;
varying vec3 vCutAt;
`;
/** A thing lying flat goes up onto the new floor, which is level where the old one dipped. */
const CUT_VERTEX_END = `
  vec2 cutSpot = (vCutAt.xz - uCutBox.xy) / uCutBox.zw;
  vec4 cutOld = texture2D(uCutFloor, clamp(vec2(cutSpot.x, 1.0 - cutSpot.y), 0.0, 1.0) * uCutScale);
  float cutGround = cutOld.a * 0.2 - 0.1;
  float cutLift = max(0.0, uCutLevel + 0.004 - min(cutGround, vCutAt.y)) * max(smoothstep(0.2, 0.5, cutOld.r), smoothstep(0.0, 0.03, cutOld.b)) * (1.0 - smoothstep(0.15, 0.4, vCutAt.y - cutGround));
  gl_Position += projectionMatrix * (viewMatrix * vec4(0.0, cutLift, 0.0, 0.0));
}`;
const CUT_FRAGMENT_HEAD = `
uniform sampler2D uCutFloor;
uniform vec4 uCutBox;
uniform vec2 uCutScale;
uniform vec3 uCutUsual;
uniform sampler2D uCutOdds;
uniform sampler2D uCutStands;
uniform vec4 uCutStandBox;
uniform float uCutTall;
uniform float uCutLow;
uniform float uCutShelf;
varying vec3 vCutAt;
#ifdef CUT_ROOM
uniform vec4 uCutWalls[${CUT_WALLS}];
#endif
bool isOldFloor(vec3 seen) {
  vec2 at = (vCutAt.xz - uCutBox.xy) / uCutBox.zw;
  vec4 old = texture2D(uCutFloor, clamp(vec2(at.x, 1.0 - at.y), 0.0, 1.0) * uCutScale);
  float rise = vCutAt.y - (old.a * 0.2 - 0.1);
  // (nor what lies on the floor: a mat, clothes)
  if (rise > 0.22 || old.r > 0.5) return false;
  // (a wheel's rim, a cable: only what is darker than the floor right there is it)
  if (old.b > 0.02) return dot(seen, vec3(0.299, 0.587, 0.114)) > ${DARK_THING} * old.b;
#ifdef CUT_ROOM
  // the room's own scan: not the walls' foot
  for (int i = 0; i < ${CUT_WALLS}; i++) {
    vec2 along = uCutWalls[i].zw - uCutWalls[i].xy;
    vec2 off = vCutAt.xz - uCutWalls[i].xy;
    if (length(off - along * clamp(dot(off, along) / max(dot(along, along), 1e-6), 0.0, 1.0)) < 0.15) return false;
  }
#endif
  vec3 across = cross(dFdx(vCutAt), dFdy(vCutAt));
  float flatness = abs(across.y) / max(length(across), 1e-12);
  if (rise < 0.012 && flatness > 0.6) return true;
  vec3 eye = vec3(0.299, 0.587, 0.114);
  float light = (dot(seen, eye) + 0.004) / (dot(uCutUsual, eye) + 0.004);
  vec3 tint = (seen + 0.004) / (seen.r + seen.g + seen.b + 0.012) - (uCutUsual + 0.004) / (uCutUsual.r + uCutUsual.g + uCutUsual.b + 0.012);
  // (much brighter than usual only where just the light differs: floor in the sun)
  if (light < 0.18 || light > (length(tint) < 0.03 ? 2.6 : 1.8)) return false;
  if (max(abs(tint.r), abs(tint.b)) > ${TONE_FAR}) return false;
  vec2 tone = clamp(floor(tint.rb / ${TONE_STEP} + ${TONE_BINS / 2}.0), 0.0, ${TONE_BINS - 1}.0) + 0.5;
  float step8 = clamp(floor((log2(light) + 3.0) * 2.0), 0.0, ${LIGHT_BINS - 1}.0);
  vec2 odds = texture2D(uCutOdds, vec2((step8 * ${TONE_BINS}.0 + tone.x) / ${TONE_BINS * LIGHT_BINS}.0, tone.y / ${TONE_BINS}.0)).rg;
#ifdef CUT_ROOM
  // (upright with more of it above: a strip along a wall that is not in the outline, unless of the very floor's colour)
  return odds.g > 0.5 && (flatness > 0.15 || rise < 0.05 || old.g < 0.5 || (odds.g > 0.88 && rise < 0.09));
#endif
  // where the piece stands, only what is surely not its own colour, the higher up the surer; elsewhere all like the
  // floor, by furniture on feet also what the shade under it turned grey (not brighter: clothes, paper)
  float stands = texture2D(uCutStands, (vCutAt.xz - uCutStandBox.xy) / uCutStandBox.zw).r;
  // (a tall shelf stands on the floor: what is upright in it is its own, papers or clothes, but for
  // crumbs at its foot of the floor's very colour)
  if (uCutShelf > 0.5 && flatness < 0.15 && rise > 0.03 && !(length(tint) < 0.032 && light > 0.9 && rise < 0.09)) return false;
  bool greyed = uCutTall > 0.5 && length(tint) < (rise < 0.035 ? 0.09 : 0.065) && light > 0.42 && light < 1.18;
  if (stands > 0.5) return odds.r > mix(0.3, 1.1, smoothstep(0.06, 0.16, rise));
  // (a level top over the floor is a box or a board: floor the scan bent up slopes)
  if (uCutLow > 0.5 && flatness > ${LEVEL_TOP_NORMAL_Y} && rise > ${LEVEL_TOP_M}) return false;
  return greyed || (odds.g > 0.2 && odds.r > 0.35) || (uCutLow > 0.5 && odds.g > 0.7 && odds.r > 0.15);
}
`;

/** A piece's surface at these heights over the floor (m) tells its own colours; of a low piece, its upper half. */
const OWN_LOW = 0.27;
const OWN_HIGH = 1.2;

/**
 * Which colours are the old floor's and not the piece's own (`mask`: its triangles per chunk), for `cutOldFloor`: its
 * own are those it has higher up than the floor can be. With where it stands. Kept per piece `id` on `cut`.
 */
export const pieceFloorOdds = (...of) => finish(pieceFloorOddsSteps(...of));

/** The same in steps. */
export function* pieceFloorOddsSteps(renderer, chunks, cut, id, height, mask, draw = m => [chunks, m]) {
  if (cut.own.has(id)) return cut.own.get(id);
  const pictures = draw(mask);
  if (!pictures) return cut.any; // (not ready to be drawn: asked again later)
  const [drawn, masks] = pictures;
  // each triangle's middle colour as one pixel of a small picture
  const low = Math.min(OWN_LOW, height / 2);
  const W = 128;
  const areas = [];
  const cellsOf = (chunk, ci) => {
    const P = chunk.positions;
    const positions = [];
    const uvs = [];
    const vertGains = [];
    const indices = [];
    for (let t = 0; masks[ci] && t < masks[ci].length; t++) {
      if (!masks[ci][t]) continue;
      const v = [chunk.indices[t * 3], chunk.indices[t * 3 + 1], chunk.indices[t * 3 + 2]];
      const mid = (values, size, k) => (values[v[0] * size + k] + values[v[1] * size + k] + values[v[2] * size + k]) / 3;
      const y = mid(P, 3, 1);
      if (y < low || y > OWN_HIGH) continue;
      const e = [0, 1, 2].map(k => [P[v[1] * 3 + k] - P[v[0] * 3 + k], P[v[2] * 3 + k] - P[v[0] * 3 + k]]);
      const px = areas.length % W;
      const pz = Math.floor(areas.length / W);
      areas.push(Math.hypot(e[1][0] * e[2][1] - e[2][0] * e[1][1], e[2][0] * e[0][1] - e[0][0] * e[2][1], e[0][0] * e[1][1] - e[1][0] * e[0][1]));
      const at = positions.length / 3;
      for (const [dx, dz] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
        positions.push(px + dx, 0, pz + dz);
        uvs.push(mid(chunk.uvs, 2, 0), mid(chunk.uvs, 2, 1));
        for (let k = 0; k < 3; k++) vertGains.push(mid(chunk.vertGains, 3, k));
      }
      indices.push(at, at + 1, at + 2, at, at + 2, at + 3);
    }
    return { positions: Float32Array.from(positions), uvs: Float32Array.from(uvs), vertGains: Float32Array.from(vertGains), indices, texture: chunk.texture, ball: { x: W / 2, y: 0, z: 0, r: 1e4 } };
  };
  const cells = [];
  for (let ci = 0; ci < drawn.length; ci++) {
    const had = areas.length;
    cells.push(cellsOf(drawn[ci], ci));
    if (areas.length - had > 1000) yield;
  }
  yield;
  let own = null;
  let pale = 0;
  if (areas.length) {
    const H = Math.ceil(areas.length / W);
    const camera = new THREE.OrthographicCamera(0, W, 0, -H, 0.1, 20);
    camera.position.set(0, 10, 0);
    camera.up.set(0, 0, -1);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const pixels = drawScan(renderer, cells, cells.map(c => new Uint8Array(c.indices.length / 3).fill(1)), W, H, camera);
    yield;
    if (pixels) {
      const usual = cut.usual.toArray().map(v => v * 255);
      const size = TONE_BINS * TONE_BINS;
      const spread = Array.from({ length: LIGHT_BINS }, () => new Float32Array(size));
      let all = 0;
      areas.forEach((area, i) => {
        const o = ((H - 1 - Math.floor(i / W)) * W + i % W) * 4;
        const at = toneOf(pixels[o], pixels[o + 1], pixels[o + 2], usual);
        all += area;
        if (at.light > 0.42 && Math.hypot(at.u - TONE_BINS / 2, at.v - TONE_BINS / 2) * TONE_STEP < 0.05) pale += area;
        // (its brightness a little either way: the foot is in more shade)
        for (const [d, w] of [[-1, 0.3], [0, 0.4], [1, 0.3]]) spread[Math.max(0, Math.min(LIGHT_BINS - 1, at.l + d))][at.v * TONE_BINS + at.u] += area * w;
      });
      own = new Float32Array(size * LIGHT_BINS);
      spread.forEach((values, l) => own.set(boxBlur(values, TONE_BINS, TONE_BINS, 1), l * size));
      own = share1(own);
      pale /= all;
    }
  }
  yield;
  const made = { odds: oldFloorOdds(cut, own), ...pieceStands(chunks, mask, low, height), tall: height >= STAND_TALL && pale < STAND_PALE, low: height < STAND_TALL, shelf: height >= SHELF_TALL };
  cut.own.set(id, made);
  return made;
}

/**
 * Takes the old floor off a piece of furniture, pixel by pixel: the scan (and the solid model made from it) carries a
 * skirt of floor round the feet, often in the same triangle as the foot. Up to 22 cm (the scan bent the floor up under
 * clutter), what looks like the old floor goes, and anything flat at floor level; where the piece itself stands
 * (`own`, see `pieceFloorOdds`) only the lowest few cm, and only what is likelier the floor's colour than its own. `room`: for the room's own scan (scraps of floor that joined no piece), which keeps
 * the walls' foot. `toScan` takes the mesh's own coordinates to where it stood in the scan, so a moved piece is cut
 * the same. Changes `material` (one that ends in the photo's own values in gl_FragColor) and returns it.
 */
export function cutOldFloor(material, cut, toScan = new THREE.Matrix4(), own = cut.any, room = false) {
  if (room && !cut.walls) return material;
  material.onBeforeCompile = shader => {
    shader.uniforms.uCutFloor = { value: cut.texture };
    shader.uniforms.uCutBox = { value: cut.box };
    shader.uniforms.uCutScale = { value: cut.scale };
    shader.uniforms.uCutUsual = { value: cut.usual };
    shader.uniforms.uCutOdds = { value: own.odds };
    shader.uniforms.uCutStands = { value: own.stands };
    shader.uniforms.uCutStandBox = { value: own.box };
    shader.uniforms.uCutTall = { value: own.tall ? 1 : 0 };
    shader.uniforms.uCutShelf = { value: own.shelf ? 1 : 0 };
    shader.uniforms.uCutLow = { value: own.low ? 1 : 0 };
    if (room) shader.uniforms.uCutWalls = { value: cut.walls };
    shader.uniforms.uCutToScan = { value: toScan };
    shader.uniforms.uCutLevel = { value: cut.level };
    const vertexEnd = shader.vertexShader.lastIndexOf('}');
    shader.vertexShader = CUT_VERTEX_HEAD + (shader.vertexShader.slice(0, vertexEnd) + CUT_VERTEX_END).replace(/void main\(\)\s*\{/, '$& vCutAt = (uCutToScan * vec4(position, 1.0)).xyz;');
    const end = shader.fragmentShader.lastIndexOf('}');
    shader.fragmentShader = shader.fragmentShader.slice(0, end).replace(/void main\(\)\s*\{/, start => (room ? '#define CUT_ROOM\n' : '') + CUT_FRAGMENT_HEAD + start) + '  if (isOldFloor(gl_FragColor.rgb)) discard;\n}';
  };
  material.customProgramCacheKey = () => (room ? 'cutOldFloor room' : 'cutOldFloor');
  return material;
}

/** The same material for a piece's scanned bits, with the old floor taken off, or (no `cut`) all of itself kept; its
 * settings stay shared with `material`. */
export function withoutOldFloor(material, cut, own) {
  const copy = new THREE.ShaderMaterial({
    uniforms: { ...material.uniforms },
    vertexShader: material.vertexShader,
    fragmentShader: material.fragmentShader,
    transparent: material.transparent,
    side: material.side,
    wireframe: material.wireframe
  });
  return cut ? cutOldFloor(copy, cut, undefined, own || undefined) : copy;
}
