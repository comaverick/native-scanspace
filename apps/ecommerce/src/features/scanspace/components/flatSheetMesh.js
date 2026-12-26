import * as THREE from 'three';
import { createSheetUniforms, PATCH_ON_SHEET_GLSL, PATCH_SHEET_VERTEX_GLSL, setFlatSheets, SHEET_GLSL } from './flatSheets';
import { drawn, flatTarget, ON_SHEET, WALL_PAINT_GLSL } from './scanWallPaint';
import { chunkShape } from '../core/scanFloor';

/** The room's ceiling and walls as clean flat pictures: see flatSheets.js. */

/**
 * The flat pictures and the cloud's patches are drawn by the same program: a graphics card takes a second or more to make
 * one with the wall paint in it. aSlot: a patch's wall (-1: none it knows); ON_SHEET more for a wall's flat picture,
 * -ON_SHEET for the ceiling's. aOwn: the flat surface a patch lies on (sheetUnder).
 */
export const SURFACE_VERTEX_SHADER = `
attribute vec4 aRect;
attribute float aSlot;
attribute float aOwn;
varying float vSlot;
varying vec4 vRect;
varying vec2 vUv;
varying vec3 vAt;
${PATCH_SHEET_VERTEX_GLSL}
void main() {
  vUv = uv;
  vRect = aRect;
  vSlot = aSlot;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vAt = w.xyz;
  ownSheet(vAt, aOwn);
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

export const SURFACE_FRAGMENT_SHADER = `
precision highp float;
uniform sampler2D uMap;
uniform float uShowPaint;
uniform float uMaxY;
varying float vSlot;
varying vec4 vRect;
varying vec2 vUv;
varying vec3 vAt;
${WALL_PAINT_GLSL}
${PATCH_ON_SHEET_GLSL}
void main() {
  // (a flat picture is open where the room goes on behind it)
  if (vAt.y > uMaxY || (abs(vSlot) > ${ON_SHEET / 2}.0 ? textureLod(uSheetMask, vUv, 0.0).r < uSheetTold.x * 0.5 : patchOnSheet())) discard;
  vec3 tex = texture2D(uMap, clamp(vUv, vRect.xy, vRect.zw)).rgb;
  gl_FragColor = vec4(uShowPaint > 0.5 && vSlot > -${ON_SHEET / 2}.0 ? paintPatch(tex, vAt, cameraPosition, vSlot) : tex, 1.0);
}
`;

// (for the depth the crisp furniture hides behind: a window or doorway in the wall is open)
const COVER_FRAGMENT = `
precision highp float;
uniform sampler2D uSheetMask;
uniform vec3 uSheetTold;
varying vec2 vUv;
void main() {
  if (texture2D(uSheetMask, vUv).r < uSheetTold.x * 0.5) discard;
  gl_FragColor = vec4(1.0);
}
`;

const PLACES_WIDE = 1024;
const PLACES_FRAGMENT = `
precision highp float;
precision highp usampler2D;
uniform usampler2D uPlaces;
${SHEET_GLSL}
void main() {
  vec4 at = uintBitsToFloat(texelFetch(uPlaces, ivec2(gl_FragCoord.xy), 0));
  float said = floor((clamp(onSheet(at.xyz, at.w), -1.0, 1.0) * 0.5 + 0.5) * 65535.0 + 0.5);
  gl_FragColor = vec4(floor(said / 256.0), mod(said, 256.0), 0.0, 255.0) / 255.0;
}
`;

/**
 * What of the scan is part of a flat surface, worked out once: gives each photo section of `chunks` its `sheet`:
 * { corners: each corner's onSheet (flatSheets.js), triangles: 1 for each that is all part of one, so not drawn at all }.
 */
export function readOnSheets(renderer, flat, chunks) {
  const count = chunks.reduce((n, chunk) => n + chunk.positions.length / 3, 0);
  const h = Math.max(1, Math.ceil(count / PLACES_WIDE));
  const places = new Float32Array(PLACES_WIDE * h * 4);
  let at = 0;
  for (const chunk of chunks) {
    const { positions: P } = chunk, { normals } = chunkShape(chunk);
    for (let k = 0; k < P.length; k += 3) {
      places[at++] = P[k];
      places[at++] = P[k + 1];
      places[at++] = P[k + 2];
      places[at++] = normals[k + 1];
    }
  }
  const texture = new THREE.DataTexture(new Uint32Array(places.buffer), PLACES_WIDE, h, THREE.RGBAIntegerFormat, THREE.UnsignedIntType);
  texture.internalFormat = 'RGBA32UI';
  texture.needsUpdate = true;
  const uniforms = { ...createSheetUniforms(), uPlaces: { value: texture } };
  setFlatSheets(uniforms, flat);
  const material = new THREE.ShaderMaterial({ uniforms, vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }', fragmentShader: PLACES_FRAGMENT, depthTest: false, depthWrite: false });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  const target = flatTarget(PLACES_WIDE, h);
  let said;
  try {
    said = drawn(renderer, new THREE.Scene().add(mesh), new THREE.Camera(), target, { x: 0, y: 0, w: PLACES_WIDE, h });
  } finally {
    target.dispose();
    texture.dispose();
    material.dispose();
    mesh.geometry.dispose();
  }
  // (every pixel is drawn, so one without colour is a picture that could not be made)
  if (said[3] !== 255) throw new Error('the flat walls cannot be told from the scan here');
  let k = 0;
  for (const chunk of chunks) {
    const { indices: I } = chunk;
    const corners = new Float32Array(chunk.positions.length / 3);
    for (let i = 0; i < corners.length; i++, k += 4) corners[i] = (said[k] * 256 + said[k + 1]) / 32767.5 - 1;
    const triangles = new Uint8Array(I.length / 3);
    for (let t = 0; t < triangles.length; t++) triangles[t] = corners[I[t * 3]] > 0 && corners[I[t * 3 + 1]] > 0 && corners[I[t * 3 + 2]] > 0 ? 1 : 0;
    chunk.sheet = { corners, triangles };
  }
}

/** The flat pictures of a room as one mesh. `nodes`: the file's (core/glbLite.js); `uniforms`: the walls' paint and
 * createSheetUniforms'; `own`: { uShowPaint, uMaxY }. Its userData.asScan: its geometry with what a photo section of the
 * scan has too, for the paint's map (scanWallPaint.js); drawn with normals it would need a program of its own. */
export function createFlatSheets({ nodes, planes, picture }, uniforms, own) {
  const parts = nodes.filter(node => node.name.startsWith('sheet__')).flatMap(node => node.primitives.map(p => ({ ...p, name: node.name.slice(7) })));
  const corners = parts.reduce((n, p) => n + p.position.length / 3, 0);
  const position = new Float32Array(corners * 3), uv = new Float32Array(corners * 2), slot = new Float32Array(corners);
  const rect = new Float32Array(corners * 4), normal = new Float32Array(corners * 3);
  const index = [];
  let from = 0;
  for (const p of parts) {
    const count = p.position.length / 3;
    position.set(p.position, from * 3);
    uv.set(p.uv, from * 2);
    slot.fill(p.name === 'ceiling' ? -ON_SHEET : planes[p.name].slot + ON_SHEET, from, from + count);
    for (let i = 0; i < count; i++) normal.set(planes[p.name].n, (from + i) * 3);
    for (const k of p.index) index.push(k + from);
    from += count;
  }
  for (let i = 0; i < rect.length; i += 4) rect[i + 2] = rect[i + 3] = 1;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geometry.setAttribute('aSlot', new THREE.BufferAttribute(slot, 1));
  geometry.setAttribute('aRect', new THREE.BufferAttribute(rect, 4));
  geometry.setAttribute('aOwn', new THREE.BufferAttribute(new Float32Array(corners).fill(-1), 1));
  geometry.setIndex(new THREE.BufferAttribute(Uint16Array.from(index), 1));
  geometry.computeBoundingSphere();
  const asScan = new THREE.BufferGeometry();
  for (const name of ['position', 'uv']) asScan.setAttribute(name, geometry.attributes[name]);
  asScan.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  asScan.setAttribute('aVertGain', new THREE.BufferAttribute(new Float32Array(corners * 3).fill(1), 3));
  asScan.setIndex(geometry.index);
  // (seen from inside the room only, as the scanned surfaces are)
  const material = new THREE.ShaderMaterial({ uniforms: { ...uniforms, ...own, uMap: { value: picture } }, vertexShader: SURFACE_VERTEX_SHADER, fragmentShader: SURFACE_FRAGMENT_SHADER, side: THREE.FrontSide });
  material.userData = { sharedMap: true };
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'sheets';
  const { uSheetMask, uSheetTold } = uniforms;
  mesh.userData = {
    isFlatWall: true,
    asScan,
    cover: new THREE.ShaderMaterial({ uniforms: { uSheetMask, uSheetTold }, vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }', fragmentShader: COVER_FRAGMENT, colorWrite: false, side: THREE.DoubleSide })
  };
  return mesh;
}
