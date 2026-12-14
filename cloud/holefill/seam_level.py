"""Seam leveling: take away the colour steps where the scan's photos meet.

The scanned room is stitched from many photos, each colouring its own part of the mesh. Photos differ in exposure and
white balance, so where two meet the colour jumps and the room reads as patchwork. Here, at every place two photos'
parts touch, both sides are pulled to their shared average colour, and each photo's correction is spread smoothly over
its own part (a Laplace solve on its mesh), fading to nothing far from its edges. The photo's own detail and the
room's real light (a bright window wall, a dark corner) stay; only the steps go. Furniture is leveled the same way, so
its colours stay true to each other and to the room.

usage: seam_level.py <scan dir> [out mesh.bin, default: rewrite <scan>/mesh.bin]
Changes only the per-vertex gains (mesh.bin version 2, floats 8..10 of each vertex).
"""
import json, struct, sys, time
from pathlib import Path
import numpy as np
from scipy import ndimage, sparse
from scipy.sparse.linalg import spsolve
from scipy.spatial import cKDTree
from PIL import Image

t0 = time.time()
scan = Path(sys.argv[1])
out = Path(sys.argv[2]) if len(sys.argv) > 2 else scan / 'mesh.bin'
MATCH = 0.03      # m: edge points of two photos this close, facing alike, are the same spot of the room
BLUR = 6          # px of the photo (at TEX_SCALE): colours compared after this blur, so detail does not count as a step
TEX_SCALE = 0.25  # photos read at a quarter size
MAX_LOG = 0.45    # largest correction (about x1.6 / x0.64)
ROUNDS = 5        # each round halves what step is left
REG = 1e-3        # pull of every vertex towards no change (far from an edge the photo stays as it is)

man = json.loads((scan / 'room-preview.json').read_text())['metadata']['scanMesh']
raw = bytearray((scan / 'mesh.bin').read_bytes())
_, ver, nv, ni = struct.unpack('<4I', raw[:16])
if ver != 2: sys.exit('mesh.bin version 2 (per-vertex gains) needed')
V = np.frombuffer(raw, np.float32, nv * 11, 16).reshape(nv, 11).copy()
I = np.frombuffer(raw, np.uint16, ni, 16 + nv * 44).astype(np.int64)
kfs = man['keyframes']

# per photo: its triangles, its edge vertices, the blurred colour at each of its vertices, vertex normals
chunks = []
vcol = np.full((nv, 3), np.nan); vnrm = np.zeros((nv, 3)); edge = np.zeros(nv, bool); vchunk = np.full(nv, -1)
for ci, k in enumerate(kfs):
    t = I[k['indexOffset']:k['indexOffset'] + k['indexCount']].reshape(-1, 3) + k['vertexOffset']
    vo, vc = k['vertexOffset'], k['vertexCount']
    vchunk[vo:vo + vc] = ci
    if not len(t): chunks.append(None); continue
    P = V[:, :3]
    fn = np.cross(P[t[:, 1]] - P[t[:, 0]], P[t[:, 2]] - P[t[:, 0]])
    for j in range(3): np.add.at(vnrm, t[:, j], fn)
    e = np.sort(np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]]), 1)
    ue, cnt = np.unique(e, axis=0, return_counts=True)
    edge[ue[cnt == 1].ravel()] = True
    chunks.append({'tris': t, 'edges': ue, 'v0': vo, 'n': vc})
    try:
        im = Image.open(scan / k['textureFile']).convert('RGB')
        im = im.resize((max(8, int(im.width * TEX_SCALE)), max(8, int(im.height * TEX_SCALE))), Image.BILINEAR)
        im = ndimage.uniform_filter(np.asarray(im).astype(np.float32) / 255, (BLUR, BLUR, 1))
    except Exception:
        continue
    vs = np.arange(vo, vo + vc)
    u = np.clip((V[vs, 3] * (im.shape[1] - 1)).astype(int), 0, im.shape[1] - 1)
    v = np.clip((V[vs, 4] * (im.shape[0] - 1)).astype(int), 0, im.shape[0] - 1)
    vcol[vs] = im[v, u] * V[vs, 8:11]
vnrm /= np.linalg.norm(vnrm, axis=1, keepdims=True) + 1e-12
print(nv, 'vertices', len(kfs), 'photos', int(edge.sum()), 'edge vertices', round(time.time() - t0, 1), 's', flush=True)

base_gain = V[:, 8:11].copy()
for rnd in range(ROUNDS):
    # shared average colour at each edge vertex: its own and the other photos' edge points at the same spot
    ev = np.where(edge & ~np.isnan(vcol[:, 0]) & (vchunk >= 0))[0]
    ok_col = (vcol[ev].max(1) < 0.97) & (vcol[ev].min(1) > 0.02)   # clipped highlights and black say nothing
    ev = ev[ok_col]
    tree = cKDTree(V[ev, :3])
    pairs = tree.query_pairs(MATCH, output_type='ndarray')
    a, b = ev[pairs[:, 0]], ev[pairs[:, 1]]
    keep = (vchunk[a] != vchunk[b]) & ((vnrm[a] * vnrm[b]).sum(1) > 0.6)
    a, b = a[keep], b[keep]
    la, lb = np.log(np.clip(vcol[a], 0.02, 1)), np.log(np.clip(vcol[b], 0.02, 1))
    # a real edge (a shadow line, a skirting board) is not exposure: very different colours are left alone
    same = np.abs(la - lb).max(1) < 0.6
    a, b, la, lb = a[same], b[same], la[same], lb[same]
    tsum = np.zeros((nv, 3)); tcnt = np.zeros(nv)
    np.add.at(tsum, a, (lb - la) / 2); np.add.at(tcnt, a, 1)
    np.add.at(tsum, b, (la - lb) / 2); np.add.at(tcnt, b, 1)
    target = np.where(tcnt[:, None] > 0, tsum / np.maximum(tcnt, 1)[:, None], 0)
    print(len(a), 'matched edge pairs', round(time.time() - t0, 1), 's', flush=True)

    # spread each photo's edge corrections over its own part: Laplace with the matched edge vertices held (softly)
    delta = np.zeros((nv, 3))
    for ci, c in enumerate(chunks):
        if c is None: continue
        vo, n = c['v0'], c['n']
        fixed = tcnt[vo:vo + n] > 0
        if not fixed.any(): continue
        e = c['edges'] - vo
        A = sparse.csr_matrix((np.ones(2 * len(e)), (np.concatenate([e[:, 0], e[:, 1]]), np.concatenate([e[:, 1], e[:, 0]]))), shape=(n, n))
        deg = np.asarray(A.sum(1)).ravel()
        w = np.where(fixed, 10.0, 0.0)
        M = (sparse.diags(deg + w + REG) - A).tocsc()
        rhs = w[:, None] * target[vo:vo + n]
        sol = np.stack([spsolve(M, rhs[:, k]) for k in range(3)], 1)
        delta[vo:vo + n] = sol
    delta = np.clip(delta, -MAX_LOG, MAX_LOG)
    newg = np.clip(V[:, 8:11] * np.exp(delta), 0.4, 2.3)
    vcol = vcol * newg / V[:, 8:11]; V[:, 8:11] = newg

V[:, 8:11] = np.clip(V[:, 8:11], base_gain * np.exp(-MAX_LOG), base_gain * np.exp(MAX_LOG))
# The room's own walls, floor and ceiling stay exactly as scanned: only the furniture is leveled (a scanned wall that
# came out brighter or darker here no longer looks like the room that was scanned)
meta = json.loads((scan / 'room-preview.json').read_text())['metadata']
poly = np.array([[p['x'], p['z']] for p in (meta.get('floorPolygon') or [])], float)
P = V[:, :3]; ny = vnrm[:, 1]
up, down = ny > 0.85, ny < -0.85
floor_y = np.percentile(P[up, 1], 10) if up.sum() > 100 else P[:, 1].min()
ceil_y = np.percentile(P[down, 1], 90) if down.sum() > 100 else P[:, 1].max()
surf = (up & (np.abs(P[:, 1] - floor_y) < 0.08)) | (down & (np.abs(P[:, 1] - ceil_y) < 0.12))
if len(poly) >= 3:
    wd = np.full(nv, np.inf)
    for i in range(len(poly)):
        a2, b2 = poly[i], poly[(i + 1) % len(poly)]
        e = b2 - a2; t = np.clip(((P[:, [0, 2]] - a2) @ e) / max(e @ e, 1e-9), 0, 1)
        wd = np.minimum(wd, np.linalg.norm(P[:, [0, 2]] - (a2 + t[:, None] * e), axis=1))
    surf |= (np.abs(ny) < 0.35) & (wd < 0.25)
V[surf, 8:11] = base_gain[surf]
print('room surface vertices kept as scanned', int(surf.sum()), 'of', nv, flush=True)
raw[16:16 + nv * 44] = V.astype(np.float32).tobytes()
out.write_bytes(bytes(raw))
step0 = np.abs(la - lb).mean()
print('mean step at seams', round(float(step0), 3), 'changed vertices', int((np.abs(np.log(V[:, 8:11] / base_gain)).max(1) > 0.02).sum()), round(time.time() - t0, 1), 's')
