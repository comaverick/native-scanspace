"""Temporary splat test: cameras, photos and starting points of one pulled scan (.scan-debug/<id>) in OpenCV form."""
import json, struct, sys
from pathlib import Path
import numpy as np
from PIL import Image

scan = Path(sys.argv[1]); out = Path(sys.argv[2]); out.mkdir(parents=True, exist_ok=True)
(out / 'images').mkdir(exist_ok=True)

def header(p):
    b = open(p, 'rb').read(2_000_000)
    n = struct.unpack('<I', b[8:12])[0]
    return json.loads(b[12:12 + n])

h = header(scan / 'raw_scan.scraw')
minX, minZ, floorY = h['minX'], h['minZ'], h['floorY']
cams = [(f'kf_{i}.jpg', k) for i, k in enumerate(h['keyframes'])]
if (scan / 'raw_geo.scraw').exists():
    g = header(scan / 'raw_geo.scraw')
    cams += [(f'geo_{i}.jpg', k) for i, k in enumerate(g['keyframes'])]

def arr(v): return np.array(json.loads(v) if isinstance(v, str) else v, dtype=np.float64)

# Mesh vertices with colours from their textures (room coordinates -> AR world)
man = json.loads((scan / 'room-preview.json').read_text())['metadata']['scanMesh']
floorY += man.get('floorLift') or 0     # (the floor as the mesh step found it)
mb = open(scan / 'mesh.bin', 'rb').read()
magic, ver, nv, ni = struct.unpack('<4I', mb[:16])
fpv = 11 if ver == 2 else 8
V = np.frombuffer(mb, dtype=np.float32, count=nv * fpv, offset=16).reshape(nv, fpv)
import os
UV_DOWN = os.environ.get('UV_DOWN', '1') == '1'
pts, cols = [], []
tex_cache = {}
for ch in man['keyframes']:
    vo, vc = ch.get('vertexOffset', 0), ch.get('vertexCount', 0)
    f = ch.get('textureFile')
    if not vc or not f or not (scan / f).exists(): continue
    im = tex_cache.get(f) or np.asarray(Image.open(scan / f).convert('RGB'))
    tex_cache[f] = im
    vv = V[vo:vo + vc]
    u = np.clip((vv[:, 3] * (im.shape[1] - 1)).astype(int), 0, im.shape[1] - 1)
    v = np.clip(((vv[:, 4] if UV_DOWN else 1 - vv[:, 4]) * (im.shape[0] - 1)).astype(int), 0, im.shape[0] - 1)
    pts.append(vv[:, :3]); cols.append(im[v, u] / 255.0)
P = np.concatenate(pts).astype(np.float64); C = np.concatenate(cols)
sel = np.random.default_rng(0).choice(len(P), min(len(P), 150000), replace=False)
P, C = P[sel], C[sel]

def to_world(P, off):
    return P + np.array(off)

def cam_cv(k, flip_v):
    T = arr(k['cameraTransform']).reshape(4, 4).T  # column-major -> row-major c2w (ARKit: x right, y up, z back)
    c2w = T @ np.diag([1, -1, -1, 1])             # OpenCV sensor camera
    fx, fy, cx, cy = arr(k['intrinsics'])[[0, 4, 6, 7]]
    Ws, Hs = k['imageWidth'], k['imageHeight']
    tw, th = k['texWidth'], k['texHeight']
    s = th / Ws
    if k.get('orientation') == 1:   # (the phone held sideways: the sensor image as it is)
        return c2w, [x * tw / Ws for x in (fx, fy, cx, cy)], tw, th
    # upright = sensor turned 90 degrees (orientation 6): x_u = -y_s, y_u = x_s (flip_v tries the other way)
    if not flip_v:
        Rus = np.array([[0, -1, 0], [1, 0, 0], [0, 0, 1]], float); K = [fy * s, fx * s, (Hs - cy) * s, cx * s]
    else:
        Rus = np.array([[0, 1, 0], [-1, 0, 0], [0, 0, 1]], float); K = [fy * s, fx * s, cy * s, (Ws - cx) * s]
    R = c2w[:3, :3] @ Rus.T
    out = np.eye(4); out[:3, :3] = R; out[:3, 3] = c2w[:3, 3]
    return out, K, tw, th

def score(off, flip_v):
    err = []
    for name, k in cams[:64:4]:
        im = np.asarray(Image.open(scan / name).convert('RGB')) / 255.0
        c2w, (fx, fy, cx, cy), tw, th = cam_cv(k, flip_v)
        w2c = np.linalg.inv(c2w)
        X = (w2c[:3, :3] @ to_world(P, off).T).T + w2c[:3, 3]
        ok = X[:, 2] > 0.3
        u = fx * X[ok, 0] / X[ok, 2] + cx; v = fy * X[ok, 1] / X[ok, 2] + cy
        inb = (u >= 0) & (u < im.shape[1] - 1) & (v >= 0) & (v < im.shape[0] - 1)
        if inb.sum() < 100: continue
        px = im[v[inb].astype(int), u[inb].astype(int)]
        err.append(np.abs(px - C[ok][inb]).mean())
    return np.mean(err) if err else 9

# Room coordinates are the AR world minus (minX, floorY, minZ); photos are the sensor image turned clockwise
# (checked by overlaying projected points on the photos)
off, flip = [minX, floorY, minZ], False
print('colour error', round(score(off, flip), 3))
W = to_world(P, off)
frames = []
for name, k in cams:
    if not (scan / name).exists(): continue
    c2w, K, tw, th = cam_cv(k, flip)
    Image.open(scan / name).convert('RGB').save(out / 'images' / name, quality=92)
    frames.append({'file': name, 'c2w': c2w.tolist(), 'K': K, 'w': tw, 'h': th})
np.save(out / 'points.npy', W.astype(np.float32)); np.save(out / 'colors.npy', C.astype(np.float32))
json.dump({'frames': frames, 'roomOffset': off, 'minX': minX, 'minZ': minZ, 'floorY': floorY}, open(out / 'cameras.json', 'w'))
print(len(frames), 'photos', len(W), 'points')
