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
        ok = (d > 0.25) & (u >= 2) & (u < c['w'] - 2) & (v >= 2) & (v < c['h'] - 2) & (cosang > 0.45)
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

def box_mesh(lo3, hi3, step=0.04):
    """A box split into STEP-sized squares, so each part of a side can take its own photo. Faces point outward."""
    verts, faces = [], []
    for axis in range(3):
        a1, a2 = [k for k in range(3) if k != axis]
        n1 = max(1, int(np.ceil((hi3[a1] - lo3[a1]) / step))); n2 = max(1, int(np.ceil((hi3[a2] - lo3[a2]) / step)))
        g1, g2 = np.meshgrid(np.linspace(lo3[a1], hi3[a1], n1 + 1), np.linspace(lo3[a2], hi3[a2], n2 + 1), indexing='ij')
        for side, val in ((0, lo3[axis]), (1, hi3[axis])):
            if axis == 1 and side == 0: continue  # nothing under it
            v = np.zeros((g1.size, 3)); v[:, axis] = val; v[:, a1] = g1.ravel(); v[:, a2] = g2.ravel()
            base = sum(len(x) for x in verts)
            idx = np.arange(g1.size).reshape(g1.shape) + base
            q = np.stack([idx[:-1, :-1], idx[1:, :-1], idx[1:, 1:], idx[:-1, 1:]], -1).reshape(-1, 4)
            tri = np.concatenate([q[:, [0, 1, 2]], q[:, [0, 2, 3]]])
            t0 = v[tri[0] - base]
            nz = np.cross(t0[1] - t0[0], t0[2] - t0[0])[axis]
            if (nz > 0) != (side == 1): tri = tri[:, ::-1]  # outward
            verts.append(v); faces.append(tri)
    return np.concatenate(verts), np.concatenate(faces)

UNDER_OPEN = 0.3
def seen_empty(X, own):
    """Which room points the photos looked straight through: past the piece's own surface (own: points on it, dense),
    on to something behind or to nothing at all, in three photos or more and more often than something else of the
    room stood in the way. A wall just behind the piece counts too: seen under a desk, the desk is open there."""
    n = np.zeros(len(X), int); blocked = np.zeros(len(X), int)
    if len(own) > 150000: own = own[np.random.choice(len(own), 150000, replace=False)]
    for c in cams:
        fx, fy, cx, cy = c['K']; zb = c['zb']
        def to(Y):
            Q = Y @ c['w2c'][:3, :3].T + c['w2c'][:3, 3]; d = Q[:, 2]
            u = (fx * Q[:, 0] / np.maximum(d, 1e-3) + cx) / ZS; v = (fy * Q[:, 1] / np.maximum(d, 1e-3) + cy) / ZS
            ok = (d > 0.2) & (u >= 0) & (u < zb.shape[1]) & (v >= 0) & (v < zb.shape[0])
            return np.where(ok)[0], v[ok].astype(int), u[ok].astype(int), d[ok]
        _, v, u, d = to(own)
        zo = np.full(zb.shape, 99, np.float32); np.minimum.at(zo, (v, u), d); zo = ndimage.grey_erosion(zo, size=3)
        i, v, u, d = to(X)
        z, zp = zb[v, u], zo[v, u]
        past = zp > d + 0.08                      # (not behind its own surface, nor part of it)
        n[i[past & (z > d + 0.01)]] += 1
        blocked[i[past & (z <= d + 0.01)]] += 1
    return (n >= 3) & (n > blocked)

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
    # Thin, tall bits (a pole, a curtain strip, a pipe) are not part of the furniture: the footprint loses anything
    # narrower than THIN cm
    thin = max(2, int(round(0.08 / CELL)))
    core = ndimage.binary_opening(has, structure=np.ones((thin, thin), bool))
    if core.sum() > 0.3 * has.sum(): has = core
    lowest = np.where(has, occ.argmax(1), 0)
    top = np.where(has, shape[1] - 1 - occ[:, ::-1, :].argmax(1), 0)
    # on legs (table, desk, bed frame with space under): most columns start well above the floor
    raised = (lowest[has] * CELL + lo[1] > 0.3).mean() if has.any() else 0
    legs = raised > 0.55
    # small holes in the footprint get the height around them
    foot = ndimage.binary_closing(has, structure=np.ones((5, 5), bool), iterations=2) | has
    foot = ndimage.binary_fill_holes(foot)
    filled_top = ndimage.grey_closing(np.where(has, top, 0), size=(5, 5))
    top = np.where(has, top, filled_top)
    ys = np.arange(shape[1])[None, :, None]
    # Open furniture (a desk or a shelf with space under or through part of it) keeps the shape the scan saw,
    # thickened so thin parts (legs, a top, a shelf) survive the smoothing
    # tall things on legs are racks and shelves: open, not a solid body (a bed or a table is low)
    tall_legs = legs and d['height'] > 1.0
    open_frame = (not legs and raised > 0.3) or tall_legs
    if open_frame: legs = False
    if open_frame:
        occ = ndimage.binary_closing(occ, structure=np.ones((3, 3, 3), bool)) | occ
        occ = ndimage.binary_dilation(occ, structure=np.ones((3, 3, 3), bool)) & ndimage.binary_dilation(has, iterations=1)[:, None, :]
        # above the top of most of it, thin things (a pole, a lamp stem, a strip of curtain) are cut off, layer by layer
        top_k = int(np.percentile(top[has], 60))
        for y in (range(top_k + 1, shape[1]) if not tall_legs else ()):
            occ[:, y, :] = ndimage.binary_opening(occ[:, y, :], structure=np.ones((thin + 2, thin + 2), bool))
    elif not legs:
        occ = foot[:, None, :] & (ys >= floor_k) & (ys <= top[:, None, :])
    else:
        # A body held up on legs: solid from the body's own underside (seen or not) to its top; below that only
        # what the scan saw (the legs), so a bed or a table top is never a thin sheet that the blur wipes out
        body_k = int(np.percentile(lowest[has], 30))
        bottom = np.minimum(body_k, top - 3)
        body = foot[:, None, :] & (ys >= bottom[:, None, :]) & (ys <= top[:, None, :])
        legs_occ = ndimage.binary_dilation(occ, structure=np.ones((3, 3, 3), bool)) & (ys < body_k) & foot[:, None, :]
        occ = body | legs_occ
    # What no photo saw (the back of a cart, the far side under a bed) is solid down to the floor, not a hollow: only
    # space the photos looked through stays open
    if (open_frame or legs) and cams:
        fill = foot[:, None, :] & (ys >= floor_k) & (ys <= top[:, None, :]) & ~occ
        ix = np.argwhere(fill); X = (ix + 0.5) * CELL + lo
        R = np.stack([X[:, 0] * np.cos(th) + X[:, 2] * np.sin(th) + o['x'], X[:, 1], -X[:, 0] * np.sin(th) + X[:, 2] * np.cos(th) + o['z']], 1)
        empty = seen_empty(R, P)
        solid = np.zeros_like(occ); solid[tuple(ix[~empty].T)] = True
        # the space under a top (a desk's knee room): where the photos looked through a good part of it, the rest is
        # open too (hidden by a chair or a drawer, not by a panel)
        under = (has & (lowest * CELL + lo[1] > 0.3))[:, None, :] & (ys < lowest[:, None, :]) & fill
        looked = np.zeros_like(occ); looked[tuple(ix[empty].T)] = True
        share = (looked & under).sum() / max(1, under.sum())
        print('  space under it looked through', round(float(share), 2))
        if share > UNDER_OPEN: solid &= ~under
        solid = ndimage.binary_opening(solid, structure=np.ones((3, 3, 3), bool))
        # (a strip of it under a pole or a hanging edge is no body)
        lab, n = ndimage.label(solid.any(1))
        if n: solid &= (np.bincount(lab.ravel())[lab] * CELL * CELL >= 0.04)[:, None, :]
        print('  unseen inside filled', round(float(solid.sum() / max(1, fill.sum())), 2))
        occ = occ | solid
    # Box-shaped furniture (a cabinet, a shoe rack, a bin) becomes a box with flat sides
    box = None
    if foot.any():
        ii, kk = np.where(foot)
        tops = top[foot]
        fill = foot.sum() / ((np.ptp(ii) + 1) * (np.ptp(kk) + 1))
        flat_top = np.abs(tops - np.median(tops)).mean() * CELL < 0.1
        # Closed only: nearly every column of a cabinet, bin or closed box starts at the floor. A desk or table with
        # open space under it (some columns start well above the floor) keeps its real shape.
        if fill > 0.8 and flat_top and raised < 0.1:
            box = (np.array([ii.min(), floor_k, kk.min()]) * CELL + lo, (np.array([ii.max() + 1, np.percentile(tops, 90) + 1, kk.max() + 1])) * CELL + lo)
    # drop loose bits
    lab, n = ndimage.label(occ)
    if n > 1:
        sizes = ndimage.sum(occ, lab, range(1, n + 1))
        occ = np.isin(lab, 1 + np.where(sizes >= max(50, sizes.max() * 0.05))[0])
    if box is not None:
        verts, faces = box_mesh(*box)
    else:
        field = ndimage.gaussian_filter(occ.astype(np.float32), 1.0)
        field = np.pad(field, 1)
        verts, faces, _, _ = marching_cubes(field, 0.5)
        verts = (verts - 1) * CELL + lo
        verts[:, 1] = np.maximum(verts[:, 1], 0)
        faces = faces[:, ::-1]
    # Keep exactly the size the piece has in the room: the shaping (closing, blur, thickening) must not make it
    # bigger, so anything past the scanned surface's own extent is pulled back onto it
    ext_lo = np.percentile(L, 0.5, axis=0); ext_hi = np.percentile(L, 99.5, axis=0); ext_lo[1] = 0
    grow = (verts.max(0) - verts.min(0)) - (ext_hi - ext_lo)
    verts = np.clip(verts, ext_lo, ext_hi)
    print('  trimmed growth (m)', np.round(np.maximum(grow, 0), 2))
    tree = cKDTree(L)
    dist, nn = tree.query(verts, k=16, distance_upper_bound=0.2)
    w = np.where(np.isfinite(dist), 1.0 / (dist + 0.01), 0)
    w = np.where(dist <= np.minimum(dist[:, :1] * 1.6 + 0.01, 0.2), w, 0)
    nn = np.where(nn < len(L), nn, 0)
    col = (C[nn] * w[..., None]).sum(1) / np.maximum(w.sum(1, keepdims=True), 1e-9)
    # Sides no photo sees get the piece's own main colour, not colours dragged across from the nearest seen bit
    q = np.clip((C * 6).astype(int), 0, 5); key = q[:, 0] * 36 + q[:, 1] * 6 + q[:, 2]
    # (shadows are not its colour: the darkest bins count only when the piece is mostly dark)
    luma = C @ np.array([0.3, 0.59, 0.11])
    lit = luma > 0.15 if (luma > 0.15).mean() > 0.3 else np.ones(len(C), bool)
    main = C[lit & (key == np.bincount(key[lit], minlength=216).argmax())].mean(0)
    # Unseen sides carry on what was scanned straight across the piece: each point takes the colours scanned at its
    # height and place along the piece, whatever their depth (the front's on the back, the one side's on the other), a
    # little darker, as a back in shade. One coherent surface, not patches of mirrored bits on a flat colour.
    h_top = max(float(verts[:, 1].max()), 0.1)
    shade = (0.7 + 0.25 * np.clip(verts[:, 1] / h_top, 0, 1))[:, None]
    col[:] = main * shade
    if box is None:     # (a flat-sided box keeps its main colour: its dark inside would come onto the outside)
        tri = verts[faces]; fn = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
        vn = np.zeros_like(verts)
        for k in range(3): np.add.at(vn, faces[:, k], fn)
        along_x = np.abs(vn[:, 0]) > np.abs(vn[:, 2])
        sub = np.random.choice(len(L), min(len(L), 60000), replace=False)
        for side, squash in ((along_x, (0.15, 1, 1)), (~along_x, (1, 1, 0.15))):
            if not side.any(): continue
            dd, ii = cKDTree(L[sub] * squash).query(verts[side] * squash, k=24)
            w = 1.0 / (dd + 0.02)
            got = (C[sub][ii] * w[..., None]).sum(1) / w.sum(1, keepdims=True)
            near = np.clip(1.5 - dd[:, :1] / 0.15, 0, 1)     # far from anything scanned: the main colour
            col[side] = near * got * 0.85 + (1 - near) * col[side]
    f = f"{piece['id']}.glb"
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
    entries.append({'id': piece['id'], 'file': f, 'frame': 'piece', 'camera': [o['x'] + np.sin(th), 1.0, o['z'] + np.cos(th)]})  # frame: already in the piece's own frame, true size
    print(piece['id'], 'box' if box is not None else 'legs' if legs else 'open' if open_frame else 'solid', round(float(raised), 2), len(verts), 'verts', len(faces), 'faces', flush=True)
(out / 'pieces.json').write_text(json.dumps(entries))
