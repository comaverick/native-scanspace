"""Temporary test: simplified, clean furniture pieces. Each piece's scanned triangles become a solid, smooth shape
(columns filled down to the floor unless the piece stands on legs, small holes closed, marching cubes on a blurred
grid), coloured from the scan's own photo texture. Writes <scan>/rebuilt/<id>.glb + pieces.json for the viewer (?rebuilt=1)."""
import json, struct, sys
from pathlib import Path
import numpy as np
from PIL import Image
from scipy import ndimage
from scipy.spatial import cKDTree
from skimage.measure import marching_cubes

scan = Path(sys.argv[1]); info = json.loads(Path(sys.argv[2]).read_text())
CELL = float(sys.argv[3]) if len(sys.argv) > 3 else 0.02
CAMS = json.loads(Path(sys.argv[4]).read_text()) if len(sys.argv) > 4 else None
import io
out = scan / 'rebuilt'; out.mkdir(exist_ok=True)
mb = open(scan / 'mesh.bin', 'rb').read()
_, ver, nv, ni = struct.unpack('<4I', mb[:16])
fpv = 11 if ver == 2 else 8
V = np.frombuffer(mb, dtype=np.float32, count=nv * fpv, offset=16).reshape(nv, fpv)
tex = {}

def texture(f):
    if f not in tex: tex[f] = np.asarray(Image.open(scan / f).convert('RGB')).astype(np.float32) / 255.0
    return tex[f]

def samples(piece, spacing=0.006, cap=600000):
    P, C = [], []
    T = np.array(piece['tris'], dtype=np.int64)
    for ci in np.unique(T[:, 0]):
        ch = info['chunks'][ci]
        if not (scan / ch['textureFile']).exists(): continue  # hole fill: no photo
        t = T[T[:, 0] == ci][:, 1:] + ch['vertexOffset']
        A, B, Cc = V[t[:, 0]], V[t[:, 1]], V[t[:, 2]]
        area = 0.5 * np.linalg.norm(np.cross(B[:, :3] - A[:, :3], Cc[:, :3] - A[:, :3]), axis=1)
        n = np.clip(np.ceil(area / spacing ** 2).astype(int), 1, 400)
        idx = np.repeat(np.arange(len(t)), n)
        r1, r2 = np.random.rand(len(idx)), np.random.rand(len(idx))
        s = np.sqrt(r1); a, b, c = 1 - s, s * (1 - r2), s * r2
        X = a[:, None] * A[idx] + b[:, None] * B[idx] + c[:, None] * Cc[idx]
        im = texture(ch['textureFile'])
        u = np.clip((X[:, 3] * (im.shape[1] - 1)).astype(int), 0, im.shape[1] - 1)
        v = np.clip((X[:, 4] * (im.shape[0] - 1)).astype(int), 0, im.shape[0] - 1)
        gain = X[:, 8:11] if fpv == 11 else np.array(ch['colorGain'])[None]
        gain = np.where(gain > 0, gain, 1)
        P.append(X[:, :3]); C.append(np.clip(im[v, u] * gain, 0, 1))
    P, C = np.concatenate(P), np.concatenate(C)
    if len(P) > cap:
        k = np.random.choice(len(P), cap, replace=False); P, C = P[k], C[k]
    return P, C

def glb(path, parts):
    """parts: dicts with pos, idx and either col (vertex colours) or uv + jpeg bytes"""
    bufs, views, acc, prims, mats, imgs, texs = [], [], [], [], [], [], []
    off = 0
    def view(b):
        nonlocal off
        b += b'\0' * (-len(b) % 4)
        bufs.append(b); views.append({'buffer': 0, 'byteOffset': off, 'byteLength': len(b)}); off += len(b)
        return len(views) - 1
    for part in parts:
        pos = part['pos'].astype(np.float32); idx = part['idx'].astype(np.uint32).ravel()
        acc.append({'bufferView': view(pos.tobytes()), 'componentType': 5126, 'count': len(pos), 'type': 'VEC3', 'min': pos.min(0).tolist(), 'max': pos.max(0).tolist()})
        attrs = {'POSITION': len(acc) - 1}
        if 'jpeg' in part:
            acc.append({'bufferView': view(part['uv'].astype(np.float32).tobytes()), 'componentType': 5126, 'count': len(pos), 'type': 'VEC2'})
            attrs['TEXCOORD_0'] = len(acc) - 1
            imgs.append({'bufferView': view(part['jpeg']), 'mimeType': 'image/jpeg'})
            texs.append({'source': len(imgs) - 1, 'sampler': 0})
            mats.append({'pbrMetallicRoughness': {'baseColorTexture': {'index': len(texs) - 1}, 'metallicFactor': 0}})
        else:
            col = part['col']
            lin = np.where(col <= 0.04045, col / 12.92, ((col + 0.055) / 1.055) ** 2.4)  # glTF vertex colours are linear
            colb = np.concatenate([(np.clip(lin, 0, 1) * 255).round(), np.full((len(col), 1), 255)], 1).astype(np.uint8)
            acc.append({'bufferView': view(colb.tobytes()), 'componentType': 5121, 'normalized': True, 'count': len(pos), 'type': 'VEC4'})
            attrs['COLOR_0'] = len(acc) - 1
            mats.append({'pbrMetallicRoughness': {'baseColorFactor': [1, 1, 1, 1], 'metallicFactor': 0}})
        acc.append({'bufferView': view(idx.tobytes()), 'componentType': 5125, 'count': len(idx), 'type': 'SCALAR'})
        prims.append({'attributes': attrs, 'indices': len(acc) - 1, 'material': len(mats) - 1})
    blob = b''.join(bufs)
    gl = {'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': [0]}], 'nodes': [{'mesh': 0}], 'meshes': [{'primitives': prims}],
          'materials': mats, 'buffers': [{'byteLength': len(blob)}], 'bufferViews': views, 'accessors': acc}
    if imgs:
        gl.update(images=imgs, textures=texs, samplers=[{'magFilter': 9729, 'minFilter': 9729, 'wrapS': 33071, 'wrapT': 33071}])
    js = json.dumps(gl).encode(); js += b' ' * (-len(js) % 4)
    data = struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(blob)) + struct.pack('<II', len(js), 0x4E4F534A) + js + struct.pack('<II', len(blob), 0x004E4942) + blob
    path.write_bytes(data)

# Photo texturing: every face takes the photo that sees it most squarely and close up, where nothing of the
# scanned room stands in front of it (depth test against the whole scan, drawn as points into small depth maps)
gains = {}
for ch in info['chunks']:
    gains.setdefault(ch['textureFile'], ch.get('colorGain') or [1, 1, 1])
cams = []
if CAMS:
    offs = np.array(CAMS['roomOffset'])
    allp = []
    for ch in info['chunks']:
        vv = V[ch['vertexOffset']:ch['vertexOffset'] + ch['vertexCount'], :3]
        allp.append(vv)
    # whole scan as points (vertices plus triangle centres are dense enough at this depth-map size)
    T = np.frombuffer(mb, dtype=np.uint16, count=ni, offset=16 + nv * fpv * 4).astype(np.int64).reshape(-1, 3)
    roomP = np.concatenate(allp)
    ZS = 8
    for f in CAMS['frames']:
        if not (scan / f['file']).exists(): continue
        c2w = np.array(f['c2w']); c2w[:3, 3] -= offs
        w2c = np.linalg.inv(c2w)
        fx, fy, cx, cy = f['K']
        X = roomP @ w2c[:3, :3].T + w2c[:3, 3]
        ok = X[:, 2] > 0.1
        u = (fx * X[ok, 0] / X[ok, 2] + cx) / ZS; v = (fy * X[ok, 1] / X[ok, 2] + cy) / ZS
        W, H = int(np.ceil(f['w'] / ZS)), int(np.ceil(f['h'] / ZS))
        inb = (u >= 0) & (u < W) & (v >= 0) & (v < H)
        zb = np.full((H, W), np.inf, np.float32)
        np.minimum.at(zb, (v[inb].astype(int), u[inb].astype(int)), X[ok][inb, 2])
        zb = ndimage.grey_erosion(np.where(np.isfinite(zb), zb, 99), size=3)  # point gaps
        cams.append({'file': f['file'], 'w2c': w2c, 'K': f['K'], 'w': f['w'], 'h': f['h'], 'zb': zb, 'pos': c2w[:3, 3]})
    print(len(cams), 'photos for texturing', flush=True)

def photo_parts(vr, faces, fallback_col):
    """vr: vertices in room frame. Returns glb parts: one per photo used, plus vertex-coloured faces no photo sees."""
    A, B, Cc = vr[faces[:, 0]], vr[faces[:, 1]], vr[faces[:, 2]]
    ctr = (A + B + Cc) / 3
    nrm = np.cross(B - A, Cc - A); nrm /= np.linalg.norm(nrm, axis=1, keepdims=True) + 1e-12
    best = np.full(len(faces), -1); bscore = np.zeros(len(faces))
    for k, c in enumerate(cams):
        X = ctr @ c['w2c'][:3, :3].T + c['w2c'][:3, 3]
        d = X[:, 2]
        fx, fy, cx, cy = c['K']
        u = fx * X[:, 0] / np.maximum(d, 1e-3) + cx; v = fy * X[:, 1] / np.maximum(d, 1e-3) + cy
        view = ctr - c['pos']; dist = np.linalg.norm(view, axis=1); cosang = -(nrm * view).sum(1) / (dist + 1e-9)
        ok = (d > 0.25) & (u >= 2) & (u < c['w'] - 2) & (v >= 2) & (v < c['h'] - 2) & (cosang > 0.35)
        zb = c['zb']
        zi = np.clip((v / ZS).astype(int), 0, zb.shape[0] - 1); zj = np.clip((u / ZS).astype(int), 0, zb.shape[1] - 1)
        ok &= d < zb[zi, zj] + 0.10
        sc = np.where(ok, cosang ** 2 / np.maximum(dist, 0.6), 0)
        better = sc > bscore * 1.15  # stay with the photo already chosen unless clearly better: fewer seams
        best = np.where(better, k, best); bscore = np.where(better, sc, bscore)
    parts = []
    for k in np.unique(best[best >= 0]):
        c = cams[k]; fi = faces[best == k]
        vid, inv = np.unique(fi.ravel(), return_inverse=True)
        X = vr[vid] @ c['w2c'][:3, :3].T + c['w2c'][:3, 3]
        fx, fy, cx, cy = c['K']
        u = fx * X[:, 0] / X[:, 2] + cx; v = fy * X[:, 1] / X[:, 2] + cy
        im = Image.open(scan / c['file']).convert('RGB')
        sx, sy = im.size[0] / c['w'], im.size[1] / c['h']
        u, v = u * sx, v * sy
        x0, y0 = max(0, int(u.min()) - 4), max(0, int(v.min()) - 4)
        x1, y1 = min(im.size[0], int(u.max()) + 5), min(im.size[1], int(v.max()) + 5)
        crop = np.asarray(im.crop((x0, y0, x1, y1))).astype(np.float32) * np.array(gains.get(c['file'], [1, 1, 1]))
        buf = io.BytesIO(); Image.fromarray(np.clip(crop, 0, 255).astype(np.uint8)).save(buf, 'JPEG', quality=88)
        uv = np.stack([(u - x0) / (x1 - x0), (v - y0) / (y1 - y0)], 1)
        parts.append({'vid': vid, 'idx': inv.reshape(-1, 3), 'uv': uv, 'jpeg': buf.getvalue()})
    rest = faces[best < 0]
    if len(rest):
        vid, inv = np.unique(rest.ravel(), return_inverse=True)
        parts.append({'vid': vid, 'idx': inv.reshape(-1, 3), 'col': fallback_col[vid]})
    return parts, (best >= 0).mean()

entries = []
for piece in info['pieces']:
    o, d = piece['scanOrigin'], piece['dimensions']
    P, C = samples(piece)
    th = o.get('rotation', 0) or 0
    dx, dz = P[:, 0] - o['x'], P[:, 2] - o['z']
    L = np.stack([dx * np.cos(th) - dz * np.sin(th), P[:, 1], dx * np.sin(th) + dz * np.cos(th)], 1)
    keep = (np.abs(L[:, 0]) < d['width'] / 2 + 0.05) & (np.abs(L[:, 2]) < d['depth'] / 2 + 0.05) & (L[:, 1] < d['height'] + 0.05)
    L, C = L[keep], C[keep]
    lo = np.array([-d['width'] / 2 - 0.08, -0.02, -d['depth'] / 2 - 0.08]); hi = np.array([d['width'] / 2 + 0.08, d['height'] + 0.08, d['depth'] / 2 + 0.08])
    shape = np.ceil((hi - lo) / CELL).astype(int)
    ijk = np.clip(((L - lo) / CELL).astype(int), 0, shape - 1)
    cnt = np.zeros(shape, np.int32); np.add.at(cnt, tuple(ijk.T), 1)
    occ = cnt >= 3
    floor_k = int((0 - lo[1]) / CELL)
    # columns: gaps of up to 12 cm inside a column are closed
    gap = max(1, int(0.12 / CELL))
    occ = ndimage.binary_closing(occ, structure=np.ones((1, gap, 1), bool)) | occ
    has = occ.any(1)
    lowest = np.where(has, occ.argmax(1), 0)
    # on legs (table, desk, bed frame with space under): most columns start well above the floor
    raised = (lowest[has] * CELL + lo[1] > 0.3).mean() if has.any() else 0
    legs = raised > 0.55
    if not legs:
        top = np.where(has, shape[1] - 1 - occ[:, ::-1, :].argmax(1), 0)
        # small holes in the footprint get the height around them
        foot = ndimage.binary_closing(has, structure=np.ones((5, 5), bool), iterations=2) | has
        foot = ndimage.binary_fill_holes(foot)
        filled_top = ndimage.grey_closing(np.where(has, top, 0), size=(5, 5))
        top = np.where(has, top, filled_top)
        ys = np.arange(shape[1])[None, :, None]
        occ = foot[:, None, :] & (ys >= floor_k) & (ys <= top[:, None, :])
    else:
        occ = ndimage.binary_closing(occ, structure=np.ones((3, 3, 3), bool), iterations=2) | occ
    # drop loose bits
    lab, n = ndimage.label(occ)
    if n > 1:
        sizes = ndimage.sum(occ, lab, range(1, n + 1))
        occ = np.isin(lab, 1 + np.where(sizes >= max(50, sizes.max() * 0.05))[0])
    field = ndimage.gaussian_filter(occ.astype(np.float32), 1.0)
    field = np.pad(field, 1)
    verts, faces, _, _ = marching_cubes(field, 0.5)
    verts = (verts - 1) * CELL + lo
    verts[:, 1] = np.maximum(verts[:, 1], 0)
    tree = cKDTree(L)
    dist, nn = tree.query(verts, k=16, distance_upper_bound=0.2)
    w = np.where(np.isfinite(dist), 1.0 / (dist + 0.01), 0)
    w = np.where(dist <= np.minimum(dist[:, :1] * 1.6 + 0.01, 0.2), w, 0)
    nn = np.where(nn < len(L), nn, 0)
    col = (C[nn] * w[..., None]).sum(1) / np.maximum(w.sum(1, keepdims=True), 1e-9)
    col[w.sum(1) == 0] = C.mean(0)
    f = f"{piece['id']}.glb"
    faces = faces[:, ::-1]
    if cams:
        # local -> room frame
        vr = np.stack([verts[:, 0] * np.cos(th) + verts[:, 2] * np.sin(th) + o['x'], verts[:, 1], -verts[:, 0] * np.sin(th) + verts[:, 2] * np.cos(th) + o['z']], 1)
        nrm = np.cross(vr[faces[:, 1]] - vr[faces[:, 0]], vr[faces[:, 2]] - vr[faces[:, 0]])
        outward = ((vr[faces].mean(1) - vr.mean(0)) * nrm).sum(1).mean()
        if outward < 0: faces = faces[:, ::-1]
        parts, seen = photo_parts(vr, faces, col)
        for part in parts: part['pos'] = verts[part.pop('vid')]
        glb(out / f, parts)
        print('  photo-textured share', round(float(seen), 2), 'photos used', sum('jpeg' in p for p in parts), 'size MB', round((out / f).stat().st_size / 1e6, 1))
    else:
        glb(out / f, [{'pos': verts, 'idx': faces, 'col': col}])
    entries.append({'id': piece['id'], 'file': f, 'camera': [o['x'] + np.sin(th), 1.0, o['z'] + np.cos(th)]})
    print(piece['id'], 'legs' if legs else 'solid', round(float(raised), 2), len(verts), 'verts', len(faces), 'faces', flush=True)
(out / 'pieces.json').write_text(json.dumps(entries))
