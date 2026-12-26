"""Adds to a rebuilt piece the part of it that was scanned flat against a wall (a chair's back on a curtain), which the
app's cut leaves on the wall: patch_holes.py lists its triangles (patches.json "parts"). The part becomes a thin slab with
the scan's own photo on it, in the piece's model, so it moves with the piece.
usage: piece_parts.py <scan dir> <pieces.json> <patches.json> [rebuilt dir]"""
import io, json, struct, sys
from pathlib import Path
import numpy as np
from PIL import Image

THICK = 0.025    # m
OFF_WALL = 0.015 # m: it stands so far before where it was scanned: the wall's own flat picture lies there (flat_surfaces.py)
scan = Path(sys.argv[1]); info = json.loads(Path(sys.argv[2]).read_text()); parts = json.loads(Path(sys.argv[3]).read_text()).get('parts') or {}
reb = Path(sys.argv[4]) if len(sys.argv) > 4 else scan / 'rebuilt'
mb = (scan / 'mesh.bin').read_bytes()
_, ver, nv, _ = struct.unpack('<4I', mb[:16]); fpv = 11 if ver == 2 else 8
V = np.frombuffer(mb, dtype=np.float32, count=nv * fpv, offset=16).reshape(nv, fpv)


def slab(t, v, n):
    """The triangles t (into v) as a closed slab: front, back pushed THICK along n, and its edges."""
    k = len(v); e = np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]])
    seen = {}
    for a, b in e.tolist(): seen[(min(a, b), max(a, b))] = seen.get((min(a, b), max(a, b)), 0) + 1
    edge = np.array([(a, b) for a, b in e.tolist() if seen[(min(a, b), max(a, b))] == 1]).reshape(-1, 2)
    side = np.concatenate([np.stack([edge[:, 0], edge[:, 1], edge[:, 1] + k], 1), np.stack([edge[:, 0], edge[:, 1] + k, edge[:, 0] + k], 1)])
    return np.concatenate([v, v + n * THICK]), np.concatenate([t, t[:, ::-1] + k, side])


def add(path, prims):
    raw = path.read_bytes(); jl = struct.unpack('<I', raw[12:16])[0]
    g = json.loads(raw[20:20 + jl]); bl = struct.unpack('<I', raw[20 + jl:24 + jl])[0]; blob = bytearray(raw[28 + jl:28 + jl + bl])
    def view(b):
        blob.extend(b'\0' * (-len(blob) % 4)); g['bufferViews'].append({'buffer': 0, 'byteOffset': len(blob), 'byteLength': len(b)}); blob.extend(b)
        return len(g['bufferViews']) - 1
    for k in ('images', 'textures'): g.setdefault(k, [])
    g.setdefault('samplers', [{'magFilter': 9729, 'minFilter': 9729, 'wrapS': 33071, 'wrapT': 33071}])
    for pos, uv, idx, jpeg in prims:
        pos = pos.astype(np.float32); A = g['accessors']
        A.append({'bufferView': view(pos.tobytes()), 'componentType': 5126, 'count': len(pos), 'type': 'VEC3', 'min': pos.min(0).tolist(), 'max': pos.max(0).tolist()})
        A.append({'bufferView': view(uv.astype(np.float32).tobytes()), 'componentType': 5126, 'count': len(uv), 'type': 'VEC2'})
        A.append({'bufferView': view(idx.astype(np.uint32).tobytes()), 'componentType': 5125, 'count': idx.size, 'type': 'SCALAR'})
        g['images'].append({'bufferView': view(jpeg), 'mimeType': 'image/jpeg'}); g['textures'].append({'source': len(g['images']) - 1, 'sampler': 0})
        g['materials'].append({'pbrMetallicRoughness': {'baseColorTexture': {'index': len(g['textures']) - 1}, 'metallicFactor': 0}, 'doubleSided': True})
        g['meshes'][0]['primitives'].append({'attributes': {'POSITION': len(A) - 3, 'TEXCOORD_0': len(A) - 2}, 'indices': len(A) - 1, 'material': len(g['materials']) - 1})
    blob.extend(b'\0' * (-len(blob) % 4)); g['buffers'] = [{'byteLength': len(blob)}]
    js = json.dumps(g).encode(); js += b' ' * (-len(js) % 4)
    path.write_bytes(struct.pack('<III', 0x46546C67, 2, 28 + len(js) + len(blob)) + struct.pack('<II', len(js), 0x4E4F534A) + js + struct.pack('<II', len(blob), 0x004E4942) + bytes(blob))


for piece in info['pieces']:
    tris = np.array(parts.get(piece['id']) or [], np.int64).reshape(-1, 4); f = reb / f"{piece['id']}.glb"
    if not len(tris) or not f.exists(): continue
    o = piece['scanOrigin']; th = o.get('rotation', 0) or 0; prims = []
    glob = tris[:, 1:] + np.array([info['chunks'][c]['vertexOffset'] for c in tris[:, 0]])[:, None]
    A, B, C = (V[glob[:, k], :3] for k in range(3)); nn = np.cross(B - A, C - A)
    nn = nn * np.sign(nn @ nn[np.argmax(np.linalg.norm(nn, axis=1))])[:, None]; n = nn.sum(0); n[1] = 0; n /= np.linalg.norm(n) + 1e-9
    if (np.array([o['x'], 0, o['z']]) - V[glob.ravel(), :3].mean(0)) @ n > 0: n = -n      # (away from the piece)
    for ci in np.unique(tris[:, 0]):
        ch = info['chunks'][ci]
        if not (scan / ch['textureFile']).exists(): continue
        vid, inv = np.unique(glob[tris[:, 0] == ci].ravel(), return_inverse=True); W = V[vid]
        im = Image.open(scan / ch['textureFile']).convert('RGB'); u, v = W[:, 3] * im.width, W[:, 4] * im.height
        x0, y0, x1, y1 = max(0, int(u.min()) - 4), max(0, int(v.min()) - 4), min(im.width, int(u.max()) + 5), min(im.height, int(v.max()) + 5)
        if x1 - x0 < 2 or y1 - y0 < 2: continue
        gain = np.median(W[:, 8:11], axis=0) if fpv == 11 else np.array(ch.get('colorGain') or [1, 1, 1]); gain = np.where(gain > 0, gain, 1)
        buf = io.BytesIO(); Image.fromarray(np.clip(np.asarray(im.crop((x0, y0, x1, y1)), np.float32) * gain, 0, 255).astype(np.uint8)).save(buf, 'JPEG', quality=88)
        uv = np.stack([(u - x0) / (x1 - x0), (v - y0) / (y1 - y0)], 1)
        pos, idx = slab(inv.reshape(-1, 3), W[:, :3].astype(np.float64) - n * OFF_WALL, n)
        dx, dz = pos[:, 0] - o['x'], pos[:, 2] - o['z']
        pos = np.stack([dx * np.cos(th) - dz * np.sin(th), pos[:, 1], dx * np.sin(th) + dz * np.cos(th)], 1)
        prims.append((pos, np.concatenate([uv, uv]), idx, buf.getvalue()))
    if prims:
        add(f, prims); print('part added to', piece['id'], len(tris), 'triangles', flush=True)
