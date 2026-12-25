import * as THREE from 'three';

// Each scan photo is used by a small part of the room (the extra photos often by a few triangles), yet was kept whole on
// the GPU: a whole cloud room came to ~1.1 GB of textures and iPhones closed the app or lost the 3D view. Each photo is
// cut to the part its triangles use and scaled to at most this many pixels a side (main photos / extra photos), in
// power-of-two sizes so they keep mipmaps: about a quarter of the memory (~280 MB for a 290-photo room).
const MAX_SIDE_MAIN = 1024;
const MAX_SIDE_SMALL = 512;
const MAIN_PHOTO_PIXELS = 1e6;
const PAD_PX = 3;
// Photos cut between two frames: the JPEG decode and copy of each is queued for the GPU, and the queue is sent with the
// next frame, so only this many full-size photos are in memory at once
const PER_FRAME = 3;

const VERT = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

// Four taps a few source pixels apart: a box filter, so a scaled-down photo does not shimmer
const FRAG = `
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uOffset;
uniform vec2 uScale;
uniform vec2 uTap;
varying vec2 vUv;
void main() {
  vec2 p = uOffset + vUv * uScale;
  vec3 c = texture2D(uSrc, p + vec2(-uTap.x, -uTap.y)).rgb
    + texture2D(uSrc, p + vec2(uTap.x, -uTap.y)).rgb
    + texture2D(uSrc, p + vec2(-uTap.x, uTap.y)).rgb
    + texture2D(uSrc, p + vec2(uTap.x, uTap.y)).rgb;
  gl_FragColor = vec4(c * 0.25, 1.0);
}
`;

function floorPow2(x) {
  return 2 ** Math.floor(Math.log2(Math.max(16, x)));
}

export function nextFrame() {
  // In a browser the photos are drawn into the copies right away (nothing waits for a frame), and a tab in the
  // background gets about one frame a second: a short pause that is not tied to frames, or a room takes minutes
  if (typeof document !== 'undefined' && typeof MessageChannel !== 'undefined') {
    return new Promise(resolve => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => resolve();
      ch.port2.postMessage(0);
    });
  }
  return new Promise(resolve => requestAnimationFrame(() => resolve()));
}

/** The part of the photo a chunk's triangles use, in texture coordinates, or null when it has none. */
function usedRect(chunk) {
  const U = chunk.uvs;
  let u0 = Infinity;
  let v0 = Infinity;
  let u1 = -Infinity;
  let v1 = -Infinity;
  for (let i = 0; i < U.length; i += 2) {
    const u = U[i];
    const v = U[i + 1];
    if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
    if (u < u0) u0 = u;
    if (u > u1) u1 = u;
    if (v < v0) v0 = v;
    if (v > v1) v1 = v;
  }
  if (!(u1 >= u0 && v1 >= v0)) return null;
  const w = chunk.width || 1;
  const h = chunk.height || 1;
  u0 = Math.max(0, u0 - PAD_PX / w);
  v0 = Math.max(0, v0 - PAD_PX / h);
  u1 = Math.min(1, u1 + PAD_PX / w);
  v1 = Math.min(1, v1 + PAD_PX / h);
  return { u0, v0, su: Math.max(1 / w, u1 - u0), sv: Math.max(1 / h, v1 - v0) };
}

/**
 * Replaces each chunk's photo texture (loaded from a file) by a small copy of the part it uses, made on the GPU, and
 * moves the chunk's texture coordinates to match. Chunks get `renderTarget`, to dispose instead of the texture.
 * `isCancelled()` stops between photos (the room was left); the chunks done so far stay valid.
 */
export async function compactScanTextures(renderer, chunks, isCancelled = () => false) {
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uSrc: { value: null },
      uOffset: { value: new THREE.Vector2() },
      uScale: { value: new THREE.Vector2(1, 1) },
      uTap: { value: new THREE.Vector2() }
    },
    vertexShader: VERT,
    fragmentShader: FRAG,
    depthTest: false,
    depthWrite: false
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(quad);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const before = renderer.getRenderTarget();
  let sinceFrame = 0;
  try {
    for (const chunk of chunks) {
      if (isCancelled()) break;
      const src = chunk.texture;
      // (the light mode's one plain colour, or a texture not read from a photo file)
      if (!src || src.isDataTexture || chunk.renderTarget || !chunk.uvs) continue;
      const rect = usedRect(chunk);
      if (!rect) continue;
      const pxW = rect.su * (chunk.width || 1);
      const pxH = rect.sv * (chunk.height || 1);
      const cap = (chunk.width || 0) * (chunk.height || 0) >= MAIN_PHOTO_PIXELS ? MAX_SIDE_MAIN : MAX_SIDE_SMALL;
      const s = Math.min(1, cap / Math.max(pxW, pxH));
      const w = floorPow2(pxW * s);
      const h = floorPow2(pxH * s);
      const target = new THREE.WebGLRenderTarget(w, h, {
        depthBuffer: false,
        stencilBuffer: false,
        generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter,
        magFilter: THREE.LinearFilter,
        wrapS: THREE.ClampToEdgeWrapping,
        wrapT: THREE.ClampToEdgeWrapping
      });
      target.texture.colorSpace = THREE.NoColorSpace;
      // The source is only read once at about its own size or smaller: no mipmaps for it
      src.generateMipmaps = false;
      src.minFilter = THREE.LinearFilter;
      material.uniforms.uSrc.value = src;
      material.uniforms.uOffset.value.set(rect.u0, rect.v0);
      material.uniforms.uScale.value.set(rect.su, rect.sv);
      // a quarter of a target pixel each way, in source coordinates
      material.uniforms.uTap.value.set(rect.su / w * 0.25, rect.sv / h * 0.25);
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      renderer.setRenderTarget(before);
      src.dispose();
      const U = chunk.uvs;
      for (let i = 0; i < U.length; i += 2) {
        U[i] = (U[i] - rect.u0) / rect.su;
        U[i + 1] = (U[i + 1] - rect.v0) / rect.sv;
      }
      chunk.texture = target.texture;
      chunk.renderTarget = target;
      sinceFrame += 1;
      if (sinceFrame >= PER_FRAME) {
        sinceFrame = 0;
        await nextFrame();
      }
    }
  } finally {
    renderer.setRenderTarget(before);
    material.dispose();
    quad.geometry.dispose();
  }
}
