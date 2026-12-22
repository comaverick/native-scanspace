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
import os
GOOD = float(os.environ.get('PIECE_TEX_GOOD', '0.6'))
SMOOTH_PASSES = int(os.environ.get('PIECE_TEX_SMOOTH', '6'))
LEVEL = os.environ.get('PIECE_TEX_LEVEL', '1') != '0'
# PIECE_TEX_MATCH=1: photos must agree with the colour scanned at the same spot (no wall photo on a dumbbell), and each
# photo is evened out to the room's own brightness there, smoothly over MATCH_R metres. Off by default.
MATCH = os.environ.get('PIECE_TEX_MATCH', '0') == '1'
MATCH_R = float(os.environ.get('PIECE_TEX_MATCH_R', '0.12'))
COS_MIN = float(os.environ.get('PIECE_TEX_COS', '0.2'))   # grazing photos still beat a smeared colour
OCC_M = float(os.environ.get('PIECE_TEX_OCC', '0.10'))
ONLY = set(filter(None, os.environ.get('PIECE_ONLY', '').split(',')))
DIAG = os.environ.get('PIECE_TEX_DIAG') == '1'
REF = {}        # the piece being made: its scanned points and colours, in the room frame
_small = {}
def photo_small(f):
    if f not in _small:
        im = Image.open(scan / f).convert('RGB'); im.draft('RGB', (im.size[0] // 4, im.size[1] // 4))
        _small[f] = np.asarray(im.resize((max(1, im.size[0] // 4), max(1, im.size[1] // 4)), Image.BOX))
    return _small[f]
_photos = {}
def photo(f):
    if f not in _photos: _photos[f] = np.asarray(Image.open(scan / f).convert('RGB'))
    return _photos[f]
import io
out = Path(os.environ['PIECE_OUT']) if os.environ.get('PIECE_OUT') else scan / 'rebuilt'; out.mkdir(exist_ok=True)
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
        # photo pixels per metre at 1 m: the photo file's own size, not the camera's (shape photos are smaller)
        with Image.open(scan / f['file']) as im_: ppm = f['K'][0] * im_.size[0] / f['w']
        cams.append({'file': f['file'], 'w2c': w2c, 'K': f['K'], 'w': f['w'], 'h': f['h'], 'zb': zb, 'pos': c2w[:3, 3], 'ppm': ppm})
    print(len(cams), 'photos for texturing', flush=True)

UNSEEN_FROM_PHOTOS = os.environ.get('PIECE_UNSEEN_PHOTO', '1') != '0'

def photo_parts(vr, faces, fallback_col, face_plane=None):
    """vr: vertices in room frame. Returns glb parts: one per photo used, plus vertex-coloured faces no photo sees."""
    A, B, Cc = vr[faces[:, 0]], vr[faces[:, 1]], vr[faces[:, 2]]
    ctr = (A + B + Cc) / 3
    nrm = np.cross(B - A, Cc - A); nrm /= np.linalg.norm(nrm, axis=1, keepdims=True) + 1e-12
    # Every photo's score for every face: square on and close up, counted in photo pixels per metre (a sharper, bigger
    # photo of the same spot wins), 0 where the photo does not see the face
    S = np.zeros((len(faces), len(cams)), np.float32)
    if MATCH:
        dd, ii = REF['tree'].query(ctr, k=24)
        w_ = 1 / (dd + 0.01); ref_col = (REF['C'][ii] * w_[..., None]).sum(1) / w_.sum(1, keepdims=True)
        ref_dist = dd[:, 0]
        from scipy.sparse import csr_matrix
        kk = min(48, len(ctr)); dn, jn = cKDTree(ctr).query(ctr, k=kk)
        NEAR = csr_matrix((np.exp(-(dn / 0.07) ** 2).ravel(), (np.repeat(np.arange(len(ctr)), kk), jn.ravel())), shape=(len(ctr), len(ctr)))
        # where the scan's own colours change a lot within those 10 cm (print, a screen, small things on a desk) an
        # average says little about a photo: there it counts for less
        one_ = np.asarray(NEAR.sum(1)).reshape(-1, 1); mu_ = (NEAR @ ref_col) / one_
        sd_ = np.sqrt(np.maximum((NEAR @ ref_col ** 2) / one_ - mu_ ** 2, 0)).mean(1); TRUST = np.exp(-(sd_ / 0.12) ** 2)
    DG = {k: np.zeros(len(faces), bool) for k in ('frame', 'face', 'cos', 'occ25', 'lowcos_free')}
    for k, c in enumerate(cams):
        X = ctr @ c['w2c'][:3, :3].T + c['w2c'][:3, 3]
        d = X[:, 2]
        fx, fy, cx, cy = c['K']
        u = fx * X[:, 0] / np.maximum(d, 1e-3) + cx; v = fy * X[:, 1] / np.maximum(d, 1e-3) + cy
        view = ctr - c['pos']; dist = np.linalg.norm(view, axis=1); cosang = -(nrm * view).sum(1) / (dist + 1e-9)
        inf_ = (d > 0.25) & (u >= 2) & (u < c['w'] - 2) & (v >= 2) & (v < c['h'] - 2)
        ok = inf_ & (cosang > COS_MIN)
        zb = c['zb']
        zi = np.clip((v / ZS).astype(int), 0, zb.shape[0] - 1); zj = np.clip((u / ZS).astype(int), 0, zb.shape[1] - 1)
        if DIAG:
            DG['frame'] |= inf_; DG['face'] |= inf_ & (cosang > 0.1); DG['cos'] |= ok
            DG['occ25'] |= ok & (d < zb[zi, zj] + 0.25); DG['lowcos_free'] |= inf_ & (cosang > 0.15) & (d < zb[zi, zj] + OCC_M)
        ok &= d < zb[zi, zj] + OCC_M
        S[:, k] = np.where(ok, cosang ** 2 * c['ppm'] / np.maximum(dist, 0.6), 0)
        if MATCH and ok.any():
            im = photo_small(c['file']); i = np.where(ok)[0]
            pu = np.clip((u[i] / c['w'] * im.shape[1]).astype(int), 0, im.shape[1] - 1); pv = np.clip((v[i] / c['h'] * im.shape[0]).astype(int), 0, im.shape[0] - 1)
            got = np.clip(im[pv, pu] / 255.0 * np.array(gains.get(c['file'], [1, 1, 1])), 0, 1)
            # compared as averages over some 10 cm, so print and edges that sit a little off do not count against a
            # photo; brightness may differ between photos, so hue counts in full and brightness at half
            f1 = np.zeros((len(faces), 7)); f1[i, :3] = got; f1[i, 3:6] = ref_col[i]; f1[i, 6] = 1
            m1 = (NEAR @ f1)[i]; df = (m1[:, :3] - m1[:, 3:6]) / np.maximum(m1[:, 6:], 1e-6)
            dl = df.mean(1); off = np.abs(df - dl[:, None]).max(1) + 0.5 * np.abs(dl)
            S[i, k] *= (np.where(off > 0.10, np.exp(-((off - 0.10) / 0.08) ** 2), 1) + 0.02) ** TRUST[i]
            bl = np.zeros(len(faces)); bl[i] = im[pv, pu].min(1) > 248      # mostly blown-out white round here: last choice
            S[i, k] *= np.where((NEAR @ bl)[i] / np.maximum(m1[:, 6], 1e-6) > 0.6, 0.3, 1)
    seen = S.max(1) > 0
    if DIAG: print('  diag of faces: in a photo', *[f"{k} {DG[k].mean():.2f}" for k in DG], 'seen', round(float(seen.mean()), 2), flush=True)
    best = np.full(len(faces), -1)
    # Few photos per piece, each over a large area: photos are taken in order of how much of the piece they show well,
    # and a face takes the first one that shows it at least GOOD of its best: one photo for a whole side instead of
    # a different photo every few centimetres (the confetti)
    good = S >= GOOD * S.max(1, keepdims=True)
    left = seen.copy()
    while left.any():
        k = int(np.argmax((S * (good & left[:, None])).sum(0)))
        take = left & good[:, k]
        if not take.any(): break
        best[take] = k; left &= ~take
    # a flat part (a desktop, a screen, a panel) takes one photo over all of it that sees it: no patchwork of photos
    # taken moments apart (a screen's picture changes, the light on a desktop too)
    if face_plane is not None:
        for q in np.unique(face_plane[face_plane >= 0]):
            fq = np.where((face_plane == q) & seen)[0]
            if len(fq) < 20: continue
            k = int(np.argmax(((S[fq] > 0.3 * S[fq].max(1, keepdims=True)) * S[fq]).sum(0)))
            take = fq[S[fq, k] > 0]
            if len(take) > 0.6 * len(fq): best[take] = k
    # then neighbouring faces vote, so islands of one photo inside another's area join it
    ef = np.sort(np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]]), 1)
    fid = np.tile(np.arange(len(faces)), 3)
    key = ef[:, 0].astype(np.int64) * (len(vr) + 1) + ef[:, 1]
    o = np.argsort(key, kind='stable'); ks, fs = key[o], fid[o]
    same = ks[1:] == ks[:-1]
    pa, pb = fs[:-1][same], fs[1:][same]
    nf = len(cams) + 1
    for _ in range(SMOOTH_PASSES):
        # (face, neighbour's photo) pairs and how many neighbours share that photo
        pairs = np.concatenate([np.stack([pa, best[pb]], 1), np.stack([pb, best[pa]], 1)])
        pairs = pairs[pairs[:, 1] >= 0]
        if not len(pairs): break
        uk, cnt = np.unique(pairs[:, 0].astype(np.int64) * nf + pairs[:, 1], return_counts=True)
        f_, k_ = uk // nf, uk % nf
        # a neighbour's photo counts only where it still shows this face fairly well
        ok = S[f_, k_] >= 0.35 * S[f_].max(1)
        f_, k_, cnt = f_[ok], k_[ok], cnt[ok]
        own = np.zeros(len(faces), int)
        m = k_ == best[f_]
        own[f_[m]] = cnt[m]
        o = np.lexsort((cnt, f_))                      # per face, the photo most neighbours have comes last
        f_, k_, cnt = f_[o], k_[o], cnt[o]
        last = np.r_[f_[1:] != f_[:-1], True]
        f_, k_, cnt = f_[last], k_[last], cnt[last]
        switch = (cnt >= 2) & (cnt > own[f_])
        if not switch.any(): break
        best[f_[switch]] = k_[switch]
    # Colour levelling: where two photos meet, both are sampled at the same spot; each photo then gets one gain per
    # colour channel (least squares on the log colour, pulled towards 1) so the step at the seam mostly goes away
    level = {}
    face_gain = None
    if MATCH and (best >= 0).any():
        lr = np.zeros((len(faces), 3)); wt = np.zeros(len(faces))
        for k in np.unique(best[best >= 0]):
            c = cams[k]; i = np.where(best == k)[0]; im = photo_small(c['file'])
            Q = ctr[i] @ c['w2c'][:3, :3].T + c['w2c'][:3, 3]; fx, fy, cx, cy = c['K']
            pu = np.clip(((fx * Q[:, 0] / Q[:, 2] + cx) / c['w'] * im.shape[1]).astype(int), 0, im.shape[1] - 1)
            pv = np.clip(((fy * Q[:, 1] / Q[:, 2] + cy) / c['h'] * im.shape[0]).astype(int), 0, im.shape[0] - 1)
            got = np.clip(im[pv, pu] / 255.0 * np.array(gains.get(c['file'], [1, 1, 1])), 0.02, 1)
            # averages over the neighbourhood first, ratio after: detail that is a little off does not turn into a gain
            t_ = cKDTree(ctr[i]); dd, nn_ = t_.query(ctr[i], k=min(96, len(i)), distance_upper_bound=MATCH_R * 2)
            dd, nn_ = dd.reshape(len(i), -1), nn_.reshape(len(i), -1)
            w_ = np.where(np.isfinite(dd), np.exp(-(dd / MATCH_R) ** 2), 0) * np.where(nn_ < len(i), 1, 0); nn_ = np.where(nn_ < len(i), nn_, 0)
            w_ = w_ * np.exp(-(ref_dist[i][nn_] / 0.05) ** 2) + 1e-9
            a_ = (got[nn_] * w_[..., None]).sum(1) / w_.sum(1, keepdims=True); b_ = (np.clip(ref_col[i], 0.02, 1)[nn_] * w_[..., None]).sum(1) / w_.sum(1, keepdims=True)
            g_ = np.log(b_ / a_)
            m_ = g_.mean(1, keepdims=True)
            lr[i] = np.clip(m_, -0.7, 0.7) + np.clip(g_ - m_, -0.15, 0.15)
        face_gain = np.exp(lr)
    if LEVEL and not MATCH:
        m = (best[pa] >= 0) & (best[pb] >= 0) & (best[pa] != best[pb])
        ea, eb = pa[m], pb[m]
        if len(ea):
            if len(ea) > 20000:
                pick = np.random.default_rng(0).choice(len(ea), 20000, replace=False); ea, eb = ea[pick], eb[pick]
            P = (ctr[ea] + ctr[eb]) / 2
            def sample(k, X):
                c = cams[k]
                Q = X @ c['w2c'][:3, :3].T + c['w2c'][:3, 3]
                fx, fy, cx, cy = c['K']
                im = photo(c['file'])
                u = (fx * Q[:, 0] / np.maximum(Q[:, 2], 1e-3) + cx) * im.shape[1] / c['w']
                v = (fy * Q[:, 1] / np.maximum(Q[:, 2], 1e-3) + cy) * im.shape[0] / c['h']
                ui = np.clip(u.astype(int), 2, im.shape[1] - 3); vi = np.clip(v.astype(int), 2, im.shape[0] - 3)
                acc = np.zeros((len(X), 3))
                for dy in (-2, 0, 2):
                    for dx in (-2, 0, 2): acc += im[vi + dy, ui + dx].astype(np.float64)
                return acc / 9 * np.array(gains.get(c['file'], [1, 1, 1]))
            ka, kb = best[ea], best[eb]
            ca, cb = np.zeros((len(ea), 3)), np.zeros((len(ea), 3))
            for k in np.unique(np.r_[ka, kb]):
                sa, sb = ka == k, kb == k
                if sa.any(): ca[sa] = sample(k, P[sa])
                if sb.any(): cb[sb] = sample(k, P[sb])
            ok = (ca.min(1) > 8) & (cb.min(1) > 8) & (ca.max(1) < 250) & (cb.max(1) < 250)
            ks = np.unique(np.r_[ka[ok], kb[ok]]); col = {k: i for i, k in enumerate(ks)}
            if ok.sum() >= 10 and len(ks) > 1:
                from scipy.sparse import coo_matrix, vstack, identity
                from scipy.sparse.linalg import lsqr
                n = ok.sum(); ia = np.array([col[k] for k in ka[ok]]); ib = np.array([col[k] for k in kb[ok]])
                A = coo_matrix((np.r_[np.ones(n), -np.ones(n)], (np.r_[np.arange(n), np.arange(n)], np.r_[ia, ib])), shape=(n, len(ks)))
                # each seam sample counts once; the pull to 1 is worth about 30 samples per photo
                A = vstack([A, identity(len(ks)) * np.sqrt(30.0)]).tocsr()
                for ch in range(3):
                    rhs = np.r_[np.log(cb[ok, ch]) - np.log(ca[ok, ch]), np.zeros(len(ks))]
                    g = lsqr(A, rhs)[0]
                    for k, i in col.items(): level.setdefault(k, np.ones(3))[ch] = np.exp(np.clip(g[i], -0.4, 0.4))
    parts = []
    photo_sum = np.zeros((len(vr), 3)); photo_n = np.zeros(len(vr))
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
        crop = np.asarray(im.crop((x0, y0, x1, y1))).astype(np.float32) * np.array(gains.get(c['file'], [1, 1, 1])) * level.get(k, np.ones(3))
        if face_gain is not None:
            # the faces' gains spread over the photo, smoothly, on an 8 px grid
            fk = np.where(best == k)[0]; cu = (u[inv.reshape(-1, 3)].mean(1) - x0) / 8; cv_ = (v[inv.reshape(-1, 3)].mean(1) - y0) / 8
            gh, gw = (y1 - y0) // 8 + 2, (x1 - x0) // 8 + 2
            num = np.zeros((gh, gw, 3)); den = np.zeros((gh, gw)); gi = np.clip(cv_.astype(int), 0, gh - 1), np.clip(cu.astype(int), 0, gw - 1)
            np.add.at(num, gi, face_gain[fk]); np.add.at(den, gi, 1)
            tot_n, tot_d = np.zeros_like(num), np.zeros_like(den)
            for sg, ww in ((1.5, 1.0), (5, 1e-3), (20, 1e-6)):
                tot_n += ww * np.stack([ndimage.gaussian_filter(num[..., q], sg) for q in range(3)], -1); tot_d += ww * ndimage.gaussian_filter(den, sg)
            field_ = np.where(tot_d[..., None] > 1e-12, tot_n / np.maximum(tot_d, 1e-12)[..., None], face_gain[fk].mean(0))
            yy, xx = np.mgrid[0:crop.shape[0], 0:crop.shape[1]]
            crop = crop * np.stack([ndimage.map_coordinates(field_[..., q], [yy / 8 - 0.5, xx / 8 - 0.5], order=1, mode='nearest') for q in range(3)], -1)
        buf = io.BytesIO(); Image.fromarray(np.clip(crop, 0, 255).astype(np.uint8)).save(buf, 'JPEG', quality=88)
        uv = np.stack([(u - x0) / (x1 - x0), (v - y0) / (y1 - y0)], 1)
        # each corner's colour in its photo (a 7 px average), for the sides no photo sees
        sm_ = np.stack([ndimage.uniform_filter(np.clip(crop[..., q], 0, 255), 7) for q in range(3)], -1)
        got_ = sm_[np.clip((v - y0).astype(int), 0, crop.shape[0] - 1), np.clip((u - x0).astype(int), 0, crop.shape[1] - 1)] / 255.0
        np.add.at(photo_sum, vid, got_); np.add.at(photo_n, vid, 1)
        parts.append({'vid': vid, 'idx': inv.reshape(-1, 3), 'uv': uv, 'jpeg': buf.getvalue()})
    rest = faces[best < 0]
    if len(rest):
        vid, inv = np.unique(rest.ravel(), return_inverse=True)
        col_ = fallback_col.copy()
        if UNSEEN_FROM_PHOTOS and photo_n.any():
            # What no photo sees carries on the photographed colours round it (spread over the surface, a little darker
            # as in shade), instead of one flat grey-ish colour that reads as a smear on the back of a turned piece
            from scipy.sparse import coo_matrix
            e = np.r_[faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]]
            W = coo_matrix((np.ones(len(e) * 2), (np.r_[e[:, 0], e[:, 1]], np.r_[e[:, 1], e[:, 0]])), shape=(len(vr), len(vr))).tocsr()
            deg = np.asarray(W.sum(1)).ravel() + 1e-9
            fixed = photo_n > 0
            c0 = np.where(fixed[:, None], photo_sum / np.maximum(photo_n, 1)[:, None], 0.0)
            reach = fixed.astype(float); cur = c0.copy()
            for _ in range(400):
                nxt = (W @ cur) / deg[:, None]; rn = (W @ reach) / deg
                cur = np.where(fixed[:, None], c0, nxt); reach = np.where(fixed, 1.0, rn)
            got = reach > 1e-6
            spread = cur / np.maximum(reach, 1e-9)[:, None]
            # (no brighter than the shaded main colour it had: a back is in shade, a bright screen or wall in the photos
            # beside it must not light it up)
            lum = lambda z: z @ np.array([0.3, 0.59, 0.11])
            cap = np.minimum(1.0, lum(fallback_col) * 1.1 / np.maximum(lum(spread) * 0.88, 1e-4))
            col_[got] = (spread * 0.88 * cap[:, None])[got]
            print('  unseen coloured from photos', round(float(got[vid].mean()), 2), flush=True)
        parts.append({'vid': vid, 'idx': inv.reshape(-1, 3), 'col': col_[vid]})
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

POLISH = os.environ.get('PIECE_POLISH', '1') != '0'
def polish(verts, faces, box):
    """Lumps off, flat parts flat: a scan's depth is noisy, so a desktop or a screen comes out of the shaping wavy.
    Taubin smoothing (no shrinking) evens out the bumps, then large flat parts found in the shape (RANSAC planes, each
    over 3% of the surface) are pressed flat onto their plane. Nothing moves more than PLANE_TOL; the size stays."""
    if len(faces) < 50: return verts, None
    v = verts.copy(); n = len(v); label = np.full(n, -1)
    e = np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]]); e = np.concatenate([e, e[:, ::-1]])
    from scipy.sparse import coo_matrix
    A = coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n)).tocsr(); A.data[:] = 1
    deg = np.maximum(np.asarray(A.sum(1)).ravel(), 1)[:, None]
    floor_ = v[:, 1] <= 0.002                      # what stands on the floor stays on it
    for lam in [0.5, -0.53] * 4:
        v = v + lam * (A @ v / deg - v); v[floor_, 1] = verts[floor_, 1]
    tri = v[faces]; fn_ = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]); fa = np.linalg.norm(fn_, axis=1)
    vn = np.zeros_like(v)
    for k in range(3): np.add.at(vn, faces[:, k], fn_)
    vn /= np.linalg.norm(vn, axis=1, keepdims=True) + 1e-12
    va = np.zeros(n)
    for k in range(3): np.add.at(va, faces[:, k], fa / 6)
    total = va.sum(); free = np.ones(n, bool); rng = np.random.default_rng(1); flat = 0
    for _ in range(10):
        idx = np.where(free)[0]
        if len(idx) < 30: break
        best = None
        for _ in range(200):
            q = v[rng.choice(idx, 3, replace=False)]
            pn = np.cross(q[1] - q[0], q[2] - q[0]); l = np.linalg.norm(pn)
            if l < 1e-9: continue
            pn /= l; d = np.abs((v[idx] - q[0]) @ pn); m = (d < PLANE_TOL) & (np.abs(vn[idx] @ pn) > 0.9)
            a = va[idx[m]].sum()
            if best is None or a > best[0]: best = (a, pn, q[0], idx[m])
        if best is None or best[0] < 0.03 * total: break
        _, pn, p0, ins = best
        c = v[ins].mean(0); _, _, vt = np.linalg.svd(v[ins] - c, full_matrices=False); pn = vt[2]
        d = (v[ins] - c) @ pn; ok = np.abs(d) < PLANE_TOL
        v[ins[ok]] -= d[ok, None] * pn; free[ins] = False; flat += va[ins[ok]].sum(); label[ins[ok]] = label.max() + 1
    v = np.clip(v, box[0], box[1]); v[floor_, 1] = verts[floor_, 1]
    print('  polished: flat parts', round(float(flat / max(total, 1e-9)), 2), 'of the surface', flush=True)
    return v, label
PLANE_TOL = 0.015
CELL0 = CELL
for piece in info['pieces']:
    if ONLY and piece['id'] not in ONLY: continue
    CELL = piece.get('cell', CELL0)      # (a re-cut piece may ask for a finer grid, and to be kept open: 'shape')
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
    open_frame = (not legs and raised > 0.3) or tall_legs or piece.get('shape') == 'open'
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
        if fill > 0.8 and flat_top and raised < 0.1 and piece.get('shape') != 'open':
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
    plane_of = None
    if POLISH and box is None: verts, plane_of = polish(verts, faces, (verts.min(0), verts.max(0)))
    f = f"{piece['id']}.glb"
    if cams:
        # local -> room frame
        vr = np.stack([verts[:, 0] * np.cos(th) + verts[:, 2] * np.sin(th) + o['x'], verts[:, 1], -verts[:, 0] * np.sin(th) + verts[:, 2] * np.cos(th) + o['z']], 1)
        nrm = np.cross(vr[faces[:, 1]] - vr[faces[:, 0]], vr[faces[:, 2]] - vr[faces[:, 0]])
        outward = ((vr[faces].mean(1) - vr.mean(0)) * nrm).sum(1).mean()
        if outward < 0: faces = faces[:, ::-1]
        if MATCH:
            sub_ = np.random.default_rng(0).choice(len(L), min(len(L), 150000), replace=False); Ls = L[sub_]
            REF['C'] = C[sub_]
            REF['tree'] = cKDTree(np.stack([Ls[:, 0] * np.cos(th) + Ls[:, 2] * np.sin(th) + o['x'], Ls[:, 1], -Ls[:, 0] * np.sin(th) + Ls[:, 2] * np.cos(th) + o['z']], 1))
        fl = plane_of[faces] if plane_of is not None else None
        parts, seen = photo_parts(vr, faces, col, np.where((fl[:, 0] >= 0) & (fl[:, 0] == fl[:, 1]) & (fl[:, 0] == fl[:, 2]), fl[:, 0], -1) if fl is not None else None)
        for part in parts: part['pos'] = verts[part.pop('vid')]
        glb(out / f, parts)
        print('  photo-textured share', round(float(seen), 2), 'photos used', sum('jpeg' in p for p in parts), 'size MB', round((out / f).stat().st_size / 1e6, 1))
    else:
        glb(out / f, [{'pos': verts, 'idx': faces, 'col': col}])
    entries.append({'id': piece['id'], 'file': f, 'frame': 'piece', 'camera': [o['x'] + np.sin(th), 1.0, o['z'] + np.cos(th)]})  # frame: already in the piece's own frame, true size
    print(piece['id'], 'box' if box is not None else 'legs' if legs else 'open' if open_frame else 'solid', round(float(raised), 2), len(verts), 'verts', len(faces), 'faces', flush=True)
(out / 'pieces.json').write_text(json.dumps(entries))
