/**
 * Just enough glTF binary (.glb) reading for the cloud's second-stage files (hole patches, simplified pieces): each
 * node's mesh primitives with positions, optional uvs / vertex colours, indices, and the embedded JPEG of its texture.
 * Written for the files cloud/holefill/patch_holes.py and cloud/splat-test/simplify_pieces.py make (float32 positions
 * and uvs, uint8 normalized colours, uint32 or uint16 indices, one buffer). No three.js here: plain arrays.
 */

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const TYPED = {
  5121: Uint8Array,
  5123: Uint16Array,
  5125: Uint32Array,
  5126: Float32Array
};

/**
 * @param {ArrayBuffer|Uint8Array} input
 * @returns {{ nodes: { name: string, primitives: { position: Float32Array, uv: Float32Array|null,
 *   color: Uint8Array|null, index: Uint32Array, image: number }[] }[], images: Uint8Array[] }}
 */
export function parseGlb(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC) throw new Error('not a glb file');
  let at = 12;
  let json = null;
  let bin = null;
  while (at + 8 <= bytes.byteLength) {
    const len = view.getUint32(at, true);
    const type = view.getUint32(at + 4, true);
    const body = bytes.subarray(at + 8, at + 8 + len);
    if (type === CHUNK_JSON) json = JSON.parse(new TextDecoder().decode(body));
    else if (type === CHUNK_BIN) bin = body;
    at += 8 + len;
  }
  if (!json || !bin) throw new Error('glb without json or binary chunk');

  const viewBytes = i => {
    const v = json.bufferViews[i];
    return bin.subarray(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength);
  };
  const accessor = i => {
    const a = json.accessors[i];
    const T = TYPED[a.componentType];
    const src = viewBytes(a.bufferView);
    const n = a.count * COMPONENTS[a.type];
    // copy: the binary chunk may not be aligned for the typed array
    const out = new T(n);
    new Uint8Array(out.buffer).set(src.subarray((a.byteOffset || 0), (a.byteOffset || 0) + n * T.BYTES_PER_ELEMENT));
    return out;
  };
  const images = (json.images || []).map(img => viewBytes(img.bufferView).slice());
  const imageOfMaterial = m => {
    const tex = json.materials?.[m]?.pbrMetallicRoughness?.baseColorTexture;
    return tex ? json.textures[tex.index].source : -1;
  };
  const nodes = (json.nodes || []).filter(n => n.mesh !== undefined).map(n => ({
    name: n.name || '',
    primitives: json.meshes[n.mesh].primitives.map(p => {
      const idx = accessor(p.indices);
      return {
        position: accessor(p.attributes.POSITION),
        uv: p.attributes.TEXCOORD_0 !== undefined ? accessor(p.attributes.TEXCOORD_0) : null,
        color: p.attributes.COLOR_0 !== undefined ? accessor(p.attributes.COLOR_0) : null,
        index: idx instanceof Uint32Array ? idx : Uint32Array.from(idx),
        image: p.material !== undefined ? imageOfMaterial(p.material) : -1
      };
    })
  }));
  // what the scene carries besides meshes (glTF extras), e.g. the triangles hidden with each moved piece
  return { nodes, images, extras: json.scenes?.[json.scene || 0]?.extras || null };
}
