import * as THREE from 'three';
import { nextFrame } from './scanTextureCompactor';

/**
 * The cloud's patches and solid furniture come as hundreds of small meshes with a small picture each, and a phone takes
 * its time over every one of them in every frame. Here their pictures are copied side by side onto a few big ones, and
 * what shares a big one is one mesh. `aRect` is each part's own rectangle on it: past its edge a picture goes on as its
 * edge does (as when it was alone), and never shows its neighbour.
 */

// Largest side of a big picture (every phone the app runs on can draw it)
const MAX_PAGE = 4096;
// Free edge round each picture, filled with its own edge, and the grid they lie on: the smaller copies the graphics side
// makes of a big picture, down to an eighth, mix no two of them
const PAD = 8;
// Pixels of pictures copied between two frames (they are unpacked from their files then)
const PER_FRAME = 4e6;

const VERT = `
varying vec2 vUv;
uniform vec2 uGrow;
uniform vec2 uFrom;
void main() {
  vUv = uv * uGrow - uFrom;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;
const FRAG = `
precision highp float;
uniform sampler2D uSrc;
varying vec2 vUv;
void main() { gl_FragColor = vec4(texture2D(uSrc, vUv).rgb, 1.0); }
`;

const WHOLE = [0, 0, 1, 1];
const grid = v => Math.ceil(v / PAD) * PAD;

/** Places boxes [{ w, h }] on pages in rows, highest first: each gets { page, x, y }. Returns the pages' sizes. */
export function layOut(boxes) {
  const area = boxes.reduce((s, b) => s + b.w * b.h, 0);
  const width = Math.min(MAX_PAGE, Math.max(grid(Math.sqrt(area) * 1.05), ...boxes.map(b => b.w)));
  const pages = [];
  let x = 0, y = 0, row = 0;
  for (const b of [...boxes].sort((p, q) => q.h - p.h || q.w - p.w)) {
    if (x + b.w > width) {
      x = 0;
      y += row;
      row = 0;
    }
    if (!pages.length || y + b.h > MAX_PAGE) {
      pages.push({ width: 0, height: 0 });
      x = y = row = 0;
    }
    const page = pages[pages.length - 1];
    Object.assign(b, { page: pages.length - 1, x, y });
    x += b.w;
    row = Math.max(row, b.h);
    page.width = Math.max(page.width, x);
    page.height = Math.max(page.height, y + b.h);
  }
  return pages;
}

/** Copies the parts' pictures onto big ones: each part's `texture`, uv and `rect` (4 numbers a corner) then go by those. */
async function packPictures(renderer, parts, isCancelled) {
  const boxes = [];
  for (const texture of new Set(parts.map(p => p.texture))) {
    const { width, height } = texture.image || {};
    if (!width || !height || Math.max(width, height) + 2 * PAD > MAX_PAGE) return null;
    boxes.push({ texture, width, height, w: grid(width + 2 * PAD), h: grid(height + 2 * PAD) });
  }
  const pages = layOut(boxes);
  const material = new THREE.ShaderMaterial({ uniforms: { uSrc: { value: null }, uGrow: { value: new THREE.Vector2() }, uFrom: { value: new THREE.Vector2() } }, vertexShader: VERT, fragmentShader: FRAG, depthTest: false, depthWrite: false });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(quad);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const before = renderer.getRenderTarget(), auto = renderer.autoClear;
  const targets = [];
  let copied = 0, whole = false;
  try {
    for (const [n, { width, height }] of pages.entries()) {
      const target = new THREE.WebGLRenderTarget(width, height, { depthBuffer: false, stencilBuffer: false, generateMipmaps: false, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping });
      target.texture.colorSpace = THREE.NoColorSpace;
      targets.push(target);
      const own = boxes.filter(b => b.page === n);
      for (const [i, b] of own.entries()) {
        if (isCancelled()) return null;
        // (read once at its own size: no smaller copies of it)
        b.texture.generateMipmaps = false;
        b.texture.minFilter = THREE.LinearFilter;
        material.uniforms.uSrc.value = b.texture;
        material.uniforms.uGrow.value.set(b.w / b.width, b.h / b.height);
        material.uniforms.uFrom.value.set(PAD / b.width, PAD / b.height);
        // (the smaller copies of the big one: once, with its last picture)
        target.texture.generateMipmaps = i === own.length - 1;
        target.viewport.set(b.x, b.y, b.w, b.h);
        renderer.autoClear = false;
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        renderer.setRenderTarget(before);
        renderer.autoClear = auto;
        b.texture.dispose();
        copied += b.w * b.h;
        if (copied > PER_FRAME) {
          copied = 0;
          await nextFrame();
        }
      }
    }
    whole = true;
  } finally {
    renderer.setRenderTarget(before);
    renderer.autoClear = auto;
    material.dispose();
    quad.geometry.dispose();
    if (!whole) for (const target of targets) target.dispose();
  }
  const boxOf = new Map(boxes.map(b => [b.texture, b]));
  for (const part of parts) {
    const b = boxOf.get(part.texture), { width, height } = pages[b.page];
    const x = b.x + PAD, y = b.y + PAD;
    const uv = Float32Array.from(part.geometry.attributes.uv.array);
    for (let i = 0; i < uv.length; i += 2) {
      uv[i] = (x + uv[i] * b.width) / width;
      uv[i + 1] = (y + uv[i + 1] * b.height) / height;
    }
    part.packed = { uv, rect: [(x + 0.5) / width, (y + 0.5) / height, (x + b.width - 0.5) / width, (y + b.height - 0.5) / height] };
    part.texture = targets[b.page].texture;
  }
  return targets;
}

/** The parts as one geometry (those not packed must share a picture); `more`: further attributes, [name, part => its number for each corner]. */
export function joinParts(parts, more = []) {
  const corners = parts.reduce((n, p) => n + p.geometry.attributes.position.count, 0);
  const position = new Float32Array(corners * 3), uv = new Float32Array(corners * 2), rect = new Float32Array(corners * 4);
  const others = more.map(([name, value]) => [name, value, new Float32Array(corners)]);
  const index = new (corners > 65535 ? Uint32Array : Uint16Array)(parts.reduce((n, p) => n + p.geometry.index.count, 0));
  let corner = 0, at = 0;
  for (const part of parts) {
    const { attributes, index: own } = part.geometry, { count } = attributes.position;
    position.set(attributes.position.array, corner * 3);
    uv.set(part.packed ? part.packed.uv : attributes.uv.array, corner * 2);
    const [x0, y0, x1, y1] = part.packed ? part.packed.rect : WHOLE;
    for (let i = corner * 4; i < (corner + count) * 4; i += 4) {
      rect[i] = x0;
      rect[i + 1] = y0;
      rect[i + 2] = x1;
      rect[i + 3] = y1;
    }
    for (const [, value, values] of others) values.fill(value(part), corner, corner + count);
    for (let i = 0; i < own.count; i++) index[at + i] = own.array[i] + corner;
    corner += count;
    at += own.count;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geometry.setAttribute('aRect', new THREE.BufferAttribute(rect, 4));
  for (const [name, , values] of others) geometry.setAttribute(name, new THREE.BufferAttribute(values, 1));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  return geometry;
}

/**
 * Packs the patches (each keeps its mesh: they are joined where they are drawn) and the pieces `isPacked` names, whose
 * parts become one a picture. A set that cannot be packed stays as it came. `isCancelled()`: the room was left.
 */
export async function packStage2(renderer, stage2, isPacked, isCancelled = () => false) {
  if (!stage2) return;
  const owned = [];
  const { dispose } = stage2;
  stage2.dispose = () => {
    dispose();
    for (const it of owned) it.dispose();
  };
  const canPack = p => p.texture?.image && p.geometry.index && p.geometry.attributes.uv && !p.packed;
  if (stage2.patches.length && stage2.patches.every(canPack)) owned.push(...((await packPictures(renderer, stage2.patches, isCancelled)) || []));
  for (const [id, parts] of stage2.pieces) {
    if (isCancelled()) return;
    const own = parts.filter(canPack);
    if (!isPacked(id) || own.length < 2) continue;
    const targets = await packPictures(renderer, own, isCancelled);
    if (!targets) continue;
    owned.push(...targets);
    const joined = targets.map(({ texture }) => {
      const geometry = joinParts(own.filter(p => p.texture === texture));
      owned.push(geometry);
      return { name: parts[0].name, geometry, texture, packed: true };
    });
    stage2.pieces.set(id, [...joined, ...parts.filter(p => !own.includes(p))]);
  }
}
