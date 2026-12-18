"""Depth fix, step 1: one scale per photo, so that overlapping photos agree.

Every DA3 run lands at a slightly different scale, so overlapping photos from different runs put the same surface a few
cm apart (doubled layers, then confetti in the mesh). This solves one scale per photo so overlapping photos agree (least
squares on log depth ratios) and keeps the overall scale (mean log scale 0). Step 2 is in the mesh tool: with
SCANSPACE_DA3_ALIGN=0 it skips its per-photo warp of the depths.

usage (test): harmonize_depths.py <raw_scan.scraw> <raw_geo.scraw|-> <depths.f32> <meta.json> <out.f32>
"""
import io
import json
import struct
import sys
import time

import numpy as np
from PIL import Image


def read_scr(raw):
    """Cameras of a capture (.scraw bytes), in the room's frame, OpenCV axes, upright photo size."""
    _, _, hl = struct.unpack('<III', raw[:12])
    h = json.loads(raw[12:12 + hl])
    base = 12 + hl
    origin = np.array([float(h.get('minX') or 0), float(h.get('floorY') or 0), float(h.get('minZ') or 0)])
    F = np.diag([1., -1, -1, 1])
    out = []
    for kf in h.get('keyframes') or []:
        jo, jl = int(kf['jpegOffset']), int(kf['jpegLength'])
        w_up, h_up = Image.open(io.BytesIO(raw[base + jo:base + jo + jl])).size
        c2w = np.array(json.loads(kf['cameraTransform']) if isinstance(kf['cameraTransform'], str) else kf['cameraTransform'], float).reshape(4, 4).T
        c2w[:3, 3] -= origin
        w2c = F @ np.linalg.inv(c2w)
        intr = np.array(json.loads(kf['intrinsics']) if isinstance(kf['intrinsics'], str) else kf['intrinsics'], float).reshape(3, 3).T
        fx, fy, cx, cy = intr[0, 0], intr[1, 1], intr[0, 2], intr[1, 2]
        ws, hs = float(kf['imageWidth']), float(kf['imageHeight'])
        o = int(kf.get('orientation') or 1)
        if o == 6:
            sx, sy = w_up / hs, h_up / ws
            K = np.array([[fy * sx, 0, (hs - cy) * sx], [0, fx * sy, cx * sy], [0, 0, 1]])
            R = np.array([[0, -1, 0], [1, 0, 0], [0, 0, 1.]])
        elif o == 8:
            sx, sy = w_up / hs, h_up / ws
            K = np.array([[fy * sx, 0, cy * sx], [0, fx * sy, (ws - cx) * sy], [0, 0, 1]])
            R = np.array([[0, 1, 0], [-1, 0, 0], [0, 0, 1.]])
        elif o == 3:
            sx, sy = w_up / ws, h_up / hs
            K = np.array([[fx * sx, 0, (ws - cx) * sx], [0, fy * sy, (hs - cy) * sy], [0, 0, 1]])
            R = np.diag([-1, -1, 1.])
        else:
            sx, sy = w_up / ws, h_up / hs
            K = np.array([[fx * sx, 0, cx * sx], [0, fy * sy, cy * sy], [0, 0, 1]])
            R = np.eye(3)
        W = np.eye(4)
        W[:3, :3] = R @ w2c[:3, :3]
        W[:3, 3] = R @ w2c[:3, 3]
        out.append(dict(w2c=W, K=K, size=(w_up, h_up), c2w=np.linalg.inv(W)))
    return out


def backproject(f, depth):
    h, w = depth.shape
    W_, H_ = f['size']
    sx, sy = W_ / w, H_ / h
    K = f['K']
    u, v = np.meshgrid((np.arange(w) + 0.5) * sx, (np.arange(h) + 0.5) * sy)
    x = (u - K[0, 2]) / K[0, 0] * depth
    y = (v - K[1, 2]) / K[1, 1] * depth
    pc = np.stack([x, y, depth], -1).reshape(-1, 3)
    return pc @ f['c2w'][:3, :3].T + f['c2w'][:3, 3]


def project(f, pts, shape):
    h, w = shape
    W_, H_ = f['size']
    pc = pts @ f['w2c'][:3, :3].T + f['w2c'][:3, 3]
    z = pc[:, 2]
    K = f['K']
    u = (K[0, 0] * pc[:, 0] / np.maximum(z, 1e-6) + K[0, 2]) * w / W_
    v = (K[1, 1] * pc[:, 1] / np.maximum(z, 1e-6) + K[1, 2]) * h / H_
    return u, v, z


def pair_offsets(fr, stride=6):
    n = len(fr)
    pos = np.array([f['c2w'][:3, 3] for f in fr])
    fwd = np.array([f['c2w'][:3, 2] for f in fr])
    full = [backproject(f, f['da3']) for f in fr]
    rows = []
    for i in range(n):
        D = fr[i]['da3']
        h, w = D.shape
        ys, xs = np.mgrid[2:h:stride, 2:w:stride]
        idx = (ys * w + xs).ravel()
        z = D.ravel()[idx]
        ok = (z > 0.2) & (z < 5)
        P = full[i][idx[ok]]
        for j in range(n):
            if j == i or np.linalg.norm(pos[j] - pos[i]) >= 1.0 or fwd[j] @ fwd[i] <= 0.7:
                continue
            Dj = fr[j]['da3']
            hj, wj = Dj.shape
            u, v, zp = project(fr[j], P, Dj.shape)
            m = (zp > 0.2) & (u >= 0) & (v >= 0) & (u < wj - 1) & (v < hj - 1)
            if m.sum() < 200:
                continue
            zm = Dj[v[m].astype(int), u[m].astype(int)]
            good = (zm > 0.1) & (zm - zp[m] > -0.10) & (np.abs(zm / zp[m] - 1) < 0.15)
            if good.sum() < 150:
                continue
            rows.append((i, j, float(np.median(np.log(zm[good] / zp[m][good]))), int(good.sum())))
    return rows


def solve(n, rows):
    # x_j - x_i = -med (x = log scale applied to each photo); weight by sqrt(count); gauge: sum x = 0
    A = np.zeros((len(rows) + 1, n))
    b = np.zeros(len(rows) + 1)
    for k, (i, j, med, c) in enumerate(rows):
        wgt = np.sqrt(c)
        A[k, j] = wgt
        A[k, i] = -wgt
        b[k] = -med * wgt
    A[-1, :] = 100.0
    return np.linalg.lstsq(A, b, rcond=None)[0]


def harmonize(raw_bytes, geo_bytes, flat, offsets, dims, geo_indices, log=print):
    """flat: all photos' DA3 depths (key photos, then the shape photos in geo_indices order). Returns a new array."""
    kfs = read_scr(raw_bytes)
    geos = read_scr(geo_bytes) if geo_bytes else []
    frames = kfs + [geos[i] for i in geo_indices]
    frames = frames[:len(dims)]
    flat = flat.astype(np.float32).copy()
    for i, f in enumerate(frames):
        w, h = dims[i]
        o = offsets[i]
        f['da3'] = flat[o:o + w * h].reshape(h, w).astype(np.float64)
    t = time.time()
    for it in range(3):
        rows = pair_offsets(frames)
        if not rows:
            break
        meds = np.abs([r[2] for r in rows])
        # damp and clamp: a photo seen by nothing else keeps its scale
        x = np.clip(solve(len(frames), rows), -0.15, 0.15)
        log(f'harmonize iter {it}: pairs {len(rows)}, pair offset |median| {np.median(meds) * 100:.2f}% p90 {np.percentile(meds, 90) * 100:.2f}%, '
            f'scale fix p50 {np.median(np.abs(x)) * 100:.2f}% max {np.abs(x).max() * 100:.1f}% ({time.time() - t:.1f} s)')
        for f, xi in zip(frames, x):
            f['da3'] = f['da3'] * np.exp(xi)
    for i, f in enumerate(frames):
        o = offsets[i]
        flat[o:o + f['da3'].size] = f['da3'].ravel()
    return flat


if __name__ == '__main__':
    raw, geo, dep, meta, out = sys.argv[1:6]
    m = json.load(open(meta))
    gi = m.get('geoIndices')
    gb = open(geo, 'rb').read() if geo != '-' else None
    if gi is None or (gb and not gi and m.get('geoCount')):
        n = len(read_scr(gb)) if gb else 0
        gi = list(range(n)) if n <= 240 else [i * n // 240 for i in range(240)]
    res = harmonize(open(raw, 'rb').read(), gb, np.fromfile(dep, '<f4'), m['offsets'], m['dims'], gi)
    res.astype('<f4').tofile(out)
    print('saved', out)
