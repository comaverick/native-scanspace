"""Hole patches for a scanned room (test, laptop first; written so the worker can run it later).

Holes are filled with flat patches lying exactly on the room's own floor, wall and ceiling planes, stitched to the
hole's edge. Nothing the scan already shows is reshaped. Two kinds:
  - holes already there with nothing moved (gaps in a wall, the floor or the ceiling, bordered by that surface)
  - the spot each furniture piece leaves when it moves (shown only once that piece is moved)
Colour: first the real photos that saw that spot from another angle (depth tested against the scan), then, for what
no photo saw, the surface around the hole carried in (a shifted copy of the nearby floor or wall, so wood or tile
keeps its pattern), with the edge colours matched smoothly. No AI inpainting.

usage: patch_holes.py <scan dir> <pieces.json from dump_pieces.mjs> <cameras.json> [out dir, default <scan>/holefill]
Writes <out>/patches.glb (one node per patch: "hole:<plane>:<n>" or "piece:<id>:<plane>") and patches.json.
"""
import io, json, multiprocessing, os, pickle, struct, sys, time, traceback
from pathlib import Path
import numpy as np
from PIL import Image
from scipy import ndimage, sparse
from scipy.sparse.linalg import spsolve

t0 = time.time()
np.random.seed(0)  # the same points on every run: the same patches for the same scan
scan = Path(sys.argv[1]); info = json.loads(Path(sys.argv[2]).read_text()); CAMS = json.loads(Path(sys.argv[3]).read_text())
out = Path(sys.argv[4]) if len(sys.argv) > 4 else scan / 'holefill'; out.mkdir(parents=True, exist_ok=True)

PX = 0.01            # texture pixel (m)
CELL = 2             # mesh cell, in pixels
ON_PLANE = 0.06      # a scanned triangle this close to a plane (and facing along it) is that surface
BIG_HOLE = 0.4       # m²: a gap bigger than this is coloured at a coarser step (smooth colour of the surface around it)
COARSE = 4           # that coarser step, in pixels
PHOTO_MIN_AREA = 0.01  # m²: photo colour is used in solid areas at least this big, never as scattered pixels
DOOR = (0.6, 1.5, 1.7)  # a wall gap from the floor up, this wide (m) and at least this tall, mostly open: a doorway, left open
FRONT = (0.08, 0.7)  # something standing this far in front of a wall or floor gap hides it: not filled unless a photo saw it
LIFT = 0.007         # a moved piece's spot is drawn this far above the scan, so it covers the marks it left there
SPOT_REACH = 12      # px: a piece's marks (contact shadow, colour cast) are looked for this far round its footprint
WALL_PAST = 0.12     # walls run this far past each corner (no slit where two fitted walls do not quite meet)
STEP_MIN_PX = 30     # band pixels: a run of the scanned edge this long at another level is a step of the wall, not a stray
SINK = 0.004         # patches sit this far behind the surface, so the scan wins wherever both are

preview = json.loads((scan / 'room-preview.json').read_text())
man = preview['metadata']['scanMesh']
fit = man.get('roomFit') or {}
poly = np.array([[p['x'], p['z']] for p in (fit.get('floorPolygon') or preview['metadata']['floorPolygon'])])
ceil_h = float(fit.get('ceilingHeight') or preview.get('ceiling_height_m') or 2.6)

mb = (scan / 'mesh.bin').read_bytes()
_, ver, nv, ni = struct.unpack('<4I', mb[:16])
fpv = 11 if ver == 2 else 8
V = np.frombuffer(mb, np.float32, nv * fpv, 16).reshape(nv, fpv)
I = np.frombuffer(mb, np.uint16, ni, 16 + nv * fpv * 4).astype(np.int64)
kfs = man['keyframes']
tris, tchunk = [], []
for ci, k in enumerate(kfs):
    t = I[k['indexOffset']:k['indexOffset'] + k['indexCount']].reshape(-1, 3) + k['vertexOffset']
    tris.append(t); tchunk.append(np.full(len(t), ci))
T = np.concatenate(tris); TC = np.concatenate(tchunk)
chunk_start = np.cumsum([0] + [len(t) for t in tris])
is_fill = np.array([k['textureFile'] == 'hole_fill.jpg' for k in kfs])[TC]  # the old fill: replaced by the patches

# Pieces: their own triangles, and what hides with them (floor under, wall behind)
piece_tris = {}
for p in info['pieces']:
    ids = []
    for key in ('tris', 'underTris'):
        for ci, a, b, c in p.get(key, []):
            ids.append((ci, a, b, c))
    piece_tris[p['id']] = ids
# map (chunk, local a, b, c) -> global triangle index
lookup = {}
for ci, k in enumerate(kfs):
    loc = tris[ci] - k['vertexOffset']
    for j, (a, b, c) in enumerate(loc):
        lookup[(ci, a, b, c)] = chunk_start[ci] + j
# bits the app never draws (dropped off a piece as spikes, sheets, specks): not surface, their spots are holes
for p in info['pieces']:
    for key in p.get('looseTris', []):
        g = lookup.get(tuple(int(x) for x in key))
        if g is not None: is_fill[g] = True
# the torn edges the app trims off the scan before drawing it, and the wall it cuts where that swells out into the
# furniture against it (wallBulges): not on screen either, so filled behind
for key in info.get('trimmed', []) + info.get('swelling', []):
    g = lookup.get(tuple(int(x) for x in key))
    if g is not None: is_fill[g] = True
piece_of = np.full(len(T), -1)
piece_ids = list(piece_tris)
for n, pid in enumerate(piece_ids):
    for key in piece_tris[pid]:
        g = lookup.get(tuple(int(x) for x in key))
        if g is not None: piece_of[g] = n

A, B, C = V[T[:, 0], :3], V[T[:, 1], :3], V[T[:, 2], :3]
nrm = np.cross(B - A, C - A); area = 0.5 * np.linalg.norm(nrm, axis=1); nrm /= 2 * area[:, None] + 1e-12
ctr = (A + B + C) / 3

tex_cache = {}
def texture(f):
    if f not in tex_cache:
        try: tex_cache[f] = np.asarray(Image.open(scan / f).convert('RGB')).astype(np.float32) / 255
        except Exception: tex_cache[f] = None
    return tex_cache[f]

def sample_tris(sel, spacing=0.007):
    """Points on the chosen triangles, with the scan's own colour (nan where the triangle has no photo)."""
    idx_t = np.where(sel)[0]
    if not len(idx_t): return np.zeros((0, 3)), np.zeros((0, 3)), idx_t
    n = np.clip(np.ceil(area[idx_t] / spacing ** 2).astype(int), 1, 300)
    rep = np.repeat(idx_t, n)
    r1, r2 = np.random.rand(len(rep)), np.random.rand(len(rep))
    s = np.sqrt(r1); a, b, c = 1 - s, s * (1 - r2), s * r2
    X = a[:, None] * V[T[rep, 0]] + b[:, None] * V[T[rep, 1]] + c[:, None] * V[T[rep, 2]]
    col = np.full((len(rep), 3), np.nan, np.float32)
    for ci in np.unique(TC[rep]):
        im = texture(kfs[ci]['textureFile'])
        if im is None: continue
        m = TC[rep] == ci
        u = np.clip((X[m, 3] * (im.shape[1] - 1)).astype(int), 0, im.shape[1] - 1)
        v = np.clip((X[m, 4] * (im.shape[0] - 1)).astype(int), 0, im.shape[0] - 1)
        gain = X[m, 8:11] if fpv == 11 else np.array(kfs[ci].get('colorGain') or [1, 1, 1])[None]
        gain = np.where(gain > 0, gain, 1)
        col[m] = np.clip(im[v, u] * gain, 0, 1)
    return X[:, :3], col, rep

# ---- planes ----
def inside_poly(x, z):
    ins = np.zeros(len(x), bool)
    for i in range(len(poly)):
        (x1, z1), (x2, z2) = poly[i], poly[(i + 1) % len(poly)]
        hit = ((z1 > z) != (z2 > z)) & (x < (x2 - x1) * (z - z1) / (z2 - z1 + 1e-12) + x1)
        ins ^= hit
    return ins

planes = []
# floor and ceiling: their level from the scan itself
up = np.abs(nrm[:, 1]) > 0.9
fl = up & (np.abs(ctr[:, 1]) < 0.15)
floor_y = float(np.median(ctr[fl, 1])) if fl.any() else 0.0
ce = up & (ctr[:, 1] > ceil_h - 0.3)
ceil_y = float(np.median(ctr[ce, 1])) if ce.sum() > 100 else ceil_h
lo2, hi2 = poly.min(0), poly.max(0)
for kind, y, n_in in (('floor', floor_y, np.array([0, 1, 0.])), ('ceiling', ceil_y, np.array([0, -1, 0.]))):
    planes.append({'kind': kind, 'origin': np.array([lo2[0], y, lo2[1]]), 'u': np.array([1, 0, 0.]), 'v': np.array([0, 0, 1.]),
                   'n': n_in, 'size': hi2 - lo2})
sign = 1 if sum(poly[i, 0] * poly[(i + 1) % len(poly), 1] - poly[(i + 1) % len(poly), 0] * poly[i, 1] for i in range(len(poly))) > 0 else -1
for i in range(len(poly)):
    a, b = poly[i], poly[(i + 1) % len(poly)]
    L = np.linalg.norm(b - a); e = (b - a) / L
    n_in = np.array([-e[1], e[0]]) * sign  # into the room
    if np.dot(poly.mean(0) - a, n_in) < 0: n_in = -n_in
    # the wall's own surface: median offset of upright triangles facing along it, near the outline
    d = (ctr[:, 0] - a[0]) * n_in[0] + (ctr[:, 2] - a[1]) * n_in[1]
    along = (ctr[:, 0] - a[0]) * e[0] + (ctr[:, 2] - a[1]) * e[1]
    facing = np.abs(nrm[:, 0] * n_in[0] + nrm[:, 2] * n_in[1]) > 0.85
    near = facing & (np.abs(d) < 0.25) & (along > 0) & (along < L)
    off = float(np.median(d[near])) if near.sum() > 50 else 0.0
    # a little past each end: the walls are fitted on their own, so at a corner one can stop short of the next and
    # leave a slit to the outside; past the corner it is behind the next wall
    o3 = np.array([a[0] + n_in[0] * off - e[0] * WALL_PAST, floor_y, a[1] + n_in[1] * off - e[1] * WALL_PAST])
    planes.append({'kind': f'wall{i}', 'origin': o3, 'u': np.array([e[0], 0, e[1]]), 'v': np.array([0, 1, 0.]),
                   'n': np.array([n_in[0], 0, n_in[1]]), 'size': np.array([L + 2 * WALL_PAST, ceil_y - floor_y])})

# ---- cameras: depth maps of the whole scan, and of the scan without the furniture pieces ----
offs = np.array(CAMS['roomOffset']); ZS = 8
ptsP = np.concatenate([V[:, :3], ctr])  # vertices + centres
pt_piece = np.concatenate([np.full(nv, -1), piece_of])
# a vertex belongs to a piece if any of its triangles does
vp = np.full(nv, -1)
for k in range(3): vp[T[piece_of >= 0, k]] = piece_of[piece_of >= 0]
pt_piece[:nv] = vp
# In the cloud (Linux) the work is shared out over the cores by forking: each process starts with everything read so far.
# PATCH_PARALLEL=0 does it all in one process, in order, as on Windows.
PAR = hasattr(os, 'fork') and os.environ.get('PATCH_PARALLEL', '1') != '0'
CORES = int(os.environ.get('PATCH_CORES') or os.cpu_count() or 1)
def spread(fn, n):
    """[fn(0) .. fn(n - 1)], on all cores where it can."""
    global _spread
    if not PAR or CORES < 2 or n < 2: return [fn(i) for i in range(n)]
    _spread = fn     # (the forked processes find it here: nothing to send over)
    with multiprocessing.get_context('fork').Pool(min(CORES, n)) as pool: return pool.map(_spread_one, range(n), chunksize=max(1, n // (4 * CORES)))
def _spread_one(i): return _spread(i)
def camera(fi):
    f = CAMS['frames'][fi]
    if not (scan / f['file']).exists(): return None
    c2w = np.array(f['c2w']); c2w[:3, 3] -= offs
    w2c = np.linalg.inv(c2w)
    fx, fy, cx, cy = f['K']
    X = ptsP @ w2c[:3, :3].T + w2c[:3, 3]
    ok = X[:, 2] > 0.1
    u = (fx * X[:, 0] / np.maximum(X[:, 2], 1e-3) + cx) / ZS; v = (fy * X[:, 1] / np.maximum(X[:, 2], 1e-3) + cy) / ZS
    W, H = int(np.ceil(f['w'] / ZS)), int(np.ceil(f['h'] / ZS))
    inb = ok & (u >= 0) & (u < W) & (v >= 0) & (v < H)
    def zbuf(m):
        zb = np.full((H, W), 99.0, np.float32)
        np.minimum.at(zb, (v[m].astype(int), u[m].astype(int)), X[m, 2])
        return ndimage.grey_erosion(zb, size=3)
    # the pieces alone: how near the nearest piece is at each pixel, and which piece it is (nearest written last)
    mp = inb & (pt_piece >= 0)
    zp = np.full((H, W), 99.0, np.float32); zid = np.full((H, W), -1, np.int32)
    order = np.where(mp)[0][np.argsort(-X[mp, 2])]
    zp[v[order].astype(int), u[order].astype(int)] = X[order, 2]; zid[v[order].astype(int), u[order].astype(int)] = pt_piece[order]
    return {'file': f['file'], 'w2c': w2c, 'K': f['K'], 'w': f['w'], 'h': f['h'], 'pos': c2w[:3, 3],
            'zb': zbuf(inb), 'zb_bare': zbuf(inb & (pt_piece < 0)), 'zp': zp, 'zid': zid}
cams = [c for c in spread(camera, len(CAMS['frames'])) if c]
print(len(cams), 'photos', round(time.time() - t0, 1), 's', flush=True)
gains = {k['textureFile']: (k.get('colorGain') or [1, 1, 1]) for k in kfs}
photo_cache = {}
def photo(fname):
    if fname not in photo_cache:
        # kept as bytes (300 photos as float would be gigabytes); colours are scaled where they are read
        photo_cache[fname] = (np.asarray(Image.open(scan / fname).convert('RGB')), np.array(gains.get(fname, [1, 1, 1]), np.float32) / 255)
    return photo_cache[fname]

cam_of = {c['file']: c for c in cams}
# Scanned surface (not a piece) whose colour came from a photo where a piece stood in front of it: that colour is the
# piece's, a ghost of it. Such triangles go with the piece: hidden once it moves, and patched like the spot it leaves.
ghost_of = np.full(len(T), -1)
for ci, k in enumerate(kfs):
    c = cam_of.get(k['textureFile'])
    if c is None: continue
    g = np.arange(chunk_start[ci], chunk_start[ci + 1])
    g = g[(piece_of[g] < 0) & ~is_fill[g]]
    if not len(g): continue
    Q = ctr[g] @ c['w2c'][:3, :3].T + c['w2c'][:3, 3]
    d = Q[:, 2]; fx, fy, cx, cy = c['K']
    u = (fx * Q[:, 0] / np.maximum(d, 1e-3) + cx) / ZS; v = (fy * Q[:, 1] / np.maximum(d, 1e-3) + cy) / ZS
    H, W = c['zp'].shape
    ok = (d > 0.1) & (u >= 0) & (u < W) & (v >= 0) & (v < H)
    ui, vi = np.clip(u.astype(int), 0, W - 1), np.clip(v.astype(int), 0, H - 1)
    hit = ok & (c['zp'][vi, ui] < d - 0.08)
    ghost_of[g[hit]] = c['zid'][vi[hit], ui[hit]]
print('ghost triangles', int((ghost_of >= 0).sum()), flush=True)

# Scraps: small bits of scan joined to nothing (a fleck of a bed's edge, a curl of wall behind a wardrobe) would hang
# there once the furniture by them has moved. They go with the nearest piece, like its ghosts, and are patched behind.
SCRAP_M2 = 0.04
SCRAP_REACH = 0.8    # m from the piece
ghost_extra = {}
def scraps():
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    from scipy.spatial import cKDTree
    g = np.where((piece_of < 0) & ~is_fill & (ghost_of < 0))[0]
    own = np.where(piece_of >= 0)[0]
    if not len(g) or not len(own): return
    _, w = np.unique(np.round(V[:, :3] / 0.002).astype(np.int64), axis=0, return_inverse=True)
    t = w.ravel()[T[g]]; m = int(w.max()) + 1
    e = np.concatenate([t[:, :2], t[:, 1:]])
    _, lab = connected_components(coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(m, m)), directed=False)
    lab = lab[t[:, 0]]
    size = np.bincount(lab, weights=area[g])
    small = g[size[lab] < SCRAP_M2]
    if not len(small): return
    d, i = cKDTree(ctr[own]).query(ctr[small])
    # (a whole scrap goes with one piece, the one nearest to any of it)
    ls = lab[size[lab] < SCRAP_M2]; order = np.argsort(d)
    first = {}
    for k in order: first.setdefault(ls[k], (d[k], piece_of[own[i[k]]]))
    n = 0
    for k, tri in enumerate(small):
        dist, piece = first[ls[k]]
        if dist > SCRAP_REACH: continue
        ghost_of[tri] = piece; ghost_extra.setdefault(int(piece), set()).add(int(tri)); n += 1
    print('scraps', len(first), 'bits,', n, 'triangles go with a piece', flush=True)

# A part of a piece its cut missed (the back of a tub): stands off every wall, the floor and the ceiling, is small,
# touches the piece and lies close along it. It goes with the piece too.
PART_M2 = 0.3; PART_LONG = 0.8    # m
PART_TOUCH = 0.03; PART_REACH = 0.2    # m from the piece: its nearest point, and nearly all of it
def missed_parts():
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    from scipy.spatial import cKDTree
    flat = np.zeros(len(T), bool)
    for P in planes: flat |= (np.abs((ctr - P['origin']) @ P['n']) < 0.06) & (np.abs(nrm @ P['n']) > 0.7)
    g = np.where((piece_of < 0) & ~is_fill & (ghost_of < 0) & ~flat)[0]
    own = np.where(piece_of >= 0)[0]
    if not len(g) or not len(own): return
    _, w = np.unique(np.round(V[:, :3] / 0.002).astype(np.int64), axis=0, return_inverse=True)
    t = w.ravel()[T[g]]; m = int(w.max()) + 1
    e = np.concatenate([t[:, :2], t[:, 1:]])
    _, lab = connected_components(coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(m, m)), directed=False)
    _, lab = np.unique(lab[t[:, 0]], return_inverse=True)
    size = np.bincount(lab, weights=area[g])
    d, i = cKDTree(ctr[own]).query(ctr[g]); n = 0
    for k in np.where((size < PART_M2) & (size > 1e-5))[0]:
        m = lab == k; c = ctr[g[m]]
        if np.linalg.norm(np.ptp(c, axis=0)) > PART_LONG or d[m].min() > PART_TOUCH or np.percentile(d[m], 90) > PART_REACH: continue
        piece = int(np.bincount(piece_of[own[i[m]]]).argmax())
        ghost_of[g[m]] = piece; ghost_extra.setdefault(piece, set()).update(int(x) for x in g[m]); n += 1
        if size[k] > 0.01: print('  part of', piece_ids[piece], round(float(size[k]), 3), 'm2 at', c.mean(0).round(2), flush=True)
    print('missed parts', n, 'go with a piece', flush=True)
scraps()
missed_parts()

def photo_median(P3, n_in):
    """The lit colour of each 3D point over every photo that saw it unblocked (upper quarter of their light), and how
    many did. A shadow that came and went while scanning (the person scanning, their phone) is left out."""
    cols = []
    for c in cams:
        X = P3 @ c['w2c'][:3, :3].T + c['w2c'][:3, 3]
        d = X[:, 2]
        fx, fy, cx, cy = c['K']
        u = fx * X[:, 0] / np.maximum(d, 1e-3) + cx; v = fy * X[:, 1] / np.maximum(d, 1e-3) + cy
        view = P3 - c['pos']; dist = np.linalg.norm(view, axis=1); cosang = -(view @ n_in) / (dist + 1e-9)
        ok = (d > 0.25) & (u >= 2) & (u < c['w'] - 2) & (v >= 2) & (v < c['h'] - 2) & (cosang > 0.25)
        if not ok.any(): continue
        zi = np.clip((v / ZS).astype(int), 0, c['zb'].shape[0] - 1); zj = np.clip((u / ZS).astype(int), 0, c['zb'].shape[1] - 1)
        ok &= d < c['zb'][zi, zj] + 0.05
        if not ok.any(): continue
        im, g = photo(c['file'])
        sx, sy = im.shape[1] / c['w'], im.shape[0] / c['h']
        col = np.full((len(P3), 3), np.nan, np.float32)
        uu = np.clip((u[ok] * sx).astype(int), 0, im.shape[1] - 1); vv = np.clip((v[ok] * sy).astype(int), 0, im.shape[0] - 1)
        col[ok] = im[vv, uu].astype(np.float32) * g
        cols.append(col)
    if not cols: return np.full((len(P3), 3), np.nan), np.zeros(len(P3), int)
    S = np.stack(cols)
    n = (~np.isnan(S[..., 0])).sum(0)
    with np.errstate(all='ignore'):
        # the upper quarter, not the middle: the person scanning a wall stands in front of it, so their shadow is on
        # most photos of it; the few taken from aside see it lit (a glare spot is in fewer still)
        lum = S @ np.array([0.299, 0.587, 0.114], np.float32)
        q = np.nanpercentile(lum, 75, axis=0)
        pick = np.abs(lum - q[None]) == np.nanmin(np.abs(lum - q[None]), axis=0)[None]
        med = np.nanmean(np.where(pick[..., None], S, np.nan), axis=0)
    return med, n

def relight(P, img, cov, pc, depth_known, P3):
    """Shadows that are in the scan's colour but not in most photos of that spot (the person scanning, a passing
    shade): the scan there is lit back up to the photos' median, keeping its own texture. One patch over the scan."""
    G = 4
    Hp, Wp = cov.shape; Hc, Wc = -(-Hp // G), -(-Wp // G)
    pad = lambda a: np.pad(a, [(0, Hc * G - Hp), (0, Wc * G - Wp)] + [(0, 0)] * (a.ndim - 2))
    covc = pad(cov & (pc < 0)).reshape(Hc, G, Wc, G); nc = covc.sum((1, 3))
    scan_c = (pad(img).reshape(Hc, G, Wc, G, 3) * covc[..., None]).sum((1, 3)) / np.maximum(nc, 1)[..., None]
    Pc = pad(P3).reshape(Hc, G, Wc, G, 3)[:, G // 2, :, G // 2]
    use = nc >= G * G // 2
    if use.sum() < 50: return None
    med = np.full((Hc, Wc, 3), np.nan); cnt = np.zeros((Hc, Wc), int)
    m, n = photo_median(Pc[use], P['n']); med[use] = m; cnt[use] = n
    lum = lambda c: c @ np.array([0.299, 0.587, 0.114])
    ls, lm = lum(scan_c), lum(np.nan_to_num(med))
    # the photos' light against the scan's own, on the whole surface (exposure differs a little between them)
    okr = use & (cnt >= 5) & (ls > 0.03)
    if okr.sum() < 50: return None
    base = np.median(lm[okr] / ls[okr])
    shade = okr & (lm > ls * base * 1.3) & (lm - ls * base > 0.06)
    shade = ndimage.binary_opening(shade, iterations=1)
    lab, k = ndimage.label(shade)
    if not k: return None
    sizes = ndimage.sum(shade, lab, np.arange(1, k + 1)) * (G * PX) ** 2
    shade = np.isin(lab, 1 + np.where(sizes >= 0.02)[0])
    if not shade.any(): return None
    shade = ndimage.binary_closing(shade, iterations=2) & okr
    # gain per channel, smooth, 1 at the edge of the shade
    # the lit colour from the photos, brought to the scan's own white balance (worked out where both agree), smooth;
    # the scan's own fine texture laid over it
    agree = okr & ~ndimage.binary_dilation(shade, iterations=3)
    if agree.sum() < 30: return None
    wb = np.median(np.nan_to_num(med)[agree] / np.maximum(scan_c[agree], 0.02), axis=0)
    # a lit colour of another hue than the surface around is something else seen from aside (a piece's edge, a
    # reflection): those spots stay as scanned
    lit_c = np.nan_to_num(med) / wb
    chroma = lambda c: c / np.maximum(c.sum(-1, keepdims=True), 1e-3)
    lab, k = ndimage.label(shade)
    for j in range(1, k + 1):
        m = lab == j
        ring = agree & ndimage.binary_dilation(m, iterations=6)
        if ring.sum() < 10: shade[m] = False; continue
        ref = np.median(chroma(scan_c[ring]), axis=0)
        if np.abs(np.median(chroma(lit_c[m]), axis=0) - ref).max() > 0.03: shade[m] = False
    if not shade.any(): return None
    target = np.where(shade[..., None], lit_c, scan_c)
    target = ndimage.gaussian_filter(target, (1.0, 1.0, 0))
    up = np.repeat(np.repeat(target, G, 0), G, 1)[:Hp, :Wp]
    up = ndimage.uniform_filter(up, (G + 1, G + 1, 1))
    R = np.repeat(np.repeat(ndimage.binary_dilation(shade, iterations=1), G, 0), G, 1)[:Hp, :Wp] & cov & (pc < 0)
    if R.sum() * PX * PX < 0.02: return None
    detail = img - ndimage.gaussian_filter(img, (3, 3, 0))
    ramp = np.clip(ndimage.distance_transform_edt(R) / 6, 0, 1)[..., None]
    out = img.copy(); out[R] = np.clip((1 - ramp) * img + ramp * (up + 0.7 * detail), 0, 1)[R]
    dep = ndimage.grey_dilation(np.where(np.isfinite(depth_known), depth_known, -1), size=5)
    dep = np.where(dep > -1, dep, np.nanmedian(depth_known))
    print(P['kind'], 'relit', round(float(R.sum() * PX * PX), 2), 'm2', flush=True)
    return {'R': R, 'img': out, 'depth': dep + LIFT}

def photo_colours(P3, n_in, bare):
    """Best photo colour for each 3D point on a plane (nan where no photo saw it unblocked)."""
    best = np.zeros(len(P3)); col = np.full((len(P3), 3), np.nan, np.float32)
    for c in cams:
        X = P3 @ c['w2c'][:3, :3].T + c['w2c'][:3, 3]
        d = X[:, 2]
        fx, fy, cx, cy = c['K']
        u = fx * X[:, 0] / np.maximum(d, 1e-3) + cx; v = fy * X[:, 1] / np.maximum(d, 1e-3) + cy
        view = P3 - c['pos']; dist = np.linalg.norm(view, axis=1); cosang = -(view @ n_in) / (dist + 1e-9)
        ok = (d > 0.25) & (u >= 2) & (u < c['w'] - 2) & (v >= 2) & (v < c['h'] - 2) & (cosang > 0.3)
        if not ok.any(): continue
        zb = c['zb_bare'] if bare else c['zb']
        zi = np.clip((v / ZS).astype(int), 0, zb.shape[0] - 1); zj = np.clip((u / ZS).astype(int), 0, zb.shape[1] - 1)
        ok &= d < zb[zi, zj] + 0.05
        sc = np.where(ok, cosang ** 2 / np.maximum(dist, 0.6), 0)
        better = sc > best
        if not better.any(): continue
        im, g = photo(c['file'])
        sx, sy = im.shape[1] / c['w'], im.shape[0] / c['h']
        uu = np.clip((u[better] * sx).astype(int), 0, im.shape[1] - 1); vv = np.clip((v[better] * sy).astype(int), 0, im.shape[0] - 1)
        col[better] = im[vv, uu].astype(np.float32) * g; best[better] = sc[better]
    return np.clip(col, 0, 1)

def harmonic(R, known):
    """Values on the pixels R smoothly joining the 'known' values (nan elsewhere) around them: Laplace solve."""
    H, W = R.shape
    idx = -np.ones(R.shape, np.int64); ys, xs = np.where(R); idx[ys, xs] = np.arange(len(ys))
    rows, cols, vals = [], [], []
    rhs = np.zeros((len(ys), known.shape[2]))
    diag = np.zeros(len(ys))
    for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        ny, nx = ys + dy, xs + dx
        inb = (ny >= 0) & (ny < H) & (nx >= 0) & (nx < W)
        nyc, nxc = np.clip(ny, 0, H - 1), np.clip(nx, 0, W - 1)
        inner = inb & R[nyc, nxc]
        kn = inb & ~R[nyc, nxc] & ~np.isnan(known[nyc, nxc, 0])
        diag += inner | kn
        rows.append(np.where(inner)[0]); cols.append(idx[nyc[inner], nxc[inner]]); vals.append(-np.ones(inner.sum()))
        rhs[kn] += known[nyc[kn], nxc[kn]]
    # a faint pull towards the average known value: parts of R with no known pixel around them (cut off by the
    # plane's edge) would otherwise have no solution, and came out black
    kv = known[~np.isnan(known[..., 0])]
    mean = kv.mean(0) if len(kv) else np.full(known.shape[2], 0.5)
    diag = np.maximum(diag, 1) + 1e-3; rhs += 1e-3 * mean
    M = sparse.csr_matrix((np.concatenate(vals + [diag]), (np.concatenate(rows + [np.arange(len(ys))]), np.concatenate(cols + [np.arange(len(ys))]))), shape=(len(ys), len(ys)))
    out = np.zeros((H, W, known.shape[2])); sol = spsolve(M.tocsc(), rhs)
    out[ys, xs] = np.nan_to_num(sol.reshape(len(ys), -1), nan=0.5)
    return out

def carry_in(img, cov, R):
    """Fill R from the surface around it: a shifted copy of nearby covered surface (keeps wood or tile pattern)."""
    H, W = R.shape
    res = img.copy(); todo = R.copy()
    ys, xs = np.where(R)
    h, w = np.ptp(ys) + 1, np.ptp(xs) + 1
    for scale in (1.0, 1.5, 2.0, 0.6, 0.4, 3.0):
        for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0), (1, 1), (-1, -1), (1, -1), (-1, 1)):
            sy, sx = int(dy * (h * scale + 4)), int(dx * (w * scale + 4))
            ty, tx = np.where(todo)
            if not len(ty): return res
            fy, fx = ty + sy, tx + sx
            ok = (fy >= 0) & (fy < H) & (fx >= 0) & (fx < W)
            ok[ok] &= cov[fy[ok], fx[ok]] & ~R[fy[ok], fx[ok]]
            res[ty[ok], tx[ok]] = img[fy[ok], fx[ok]]; todo[ty[ok], tx[ok]] = False
    if todo.any():  # nothing to copy from: smooth colour from the edge
        known = np.where(cov[..., None], img, np.nan)
        res[todo] = harmonic(todo, known)[todo]
    return res

def trust_photo(pc_col, img, cov, R):
    """Photo colours only where they look like the surface around the hole. A spot the scan never caught was mostly
    hidden by something the scan also missed (a cable, a dark gap, the furniture's edge): a photo 'seeing' it through
    there shows that thing, a dark blotch on a light wall. Returns which of R's pixels keep their photo colour."""
    seen = ~np.isnan(pc_col[:, 0])
    ring = ndimage.binary_dilation(R, iterations=6) & cov & ~R
    if not seen.any() or ring.sum() < 20: return seen
    luma = lambda c: c @ np.array([0.299, 0.587, 0.114])
    ref = np.median(img[ring], axis=0); spread = max(float(np.percentile(np.abs(luma(img[ring]) - luma(ref)), 90)), 0.06)
    pl = luma(np.nan_to_num(pc_col))
    # the patch as a whole: photos far from the surface around it are not of this surface
    if abs(float(np.median(pl[seen])) - float(luma(ref))) > 2.5 * spread: return np.zeros_like(seen)
    ok = seen & (np.abs(pl - luma(ref)) < 2 * spread)
    # photo colour only in solid areas: single pixels or thin bits mixed with carried-in colour read as specks
    M = np.zeros(R.shape, bool); M[R] = ok
    M = ndimage.binary_opening(M, iterations=3)
    lab, n = ndimage.label(M)
    if n:
        sizes = ndimage.sum(M, lab, np.arange(1, n + 1))
        M = np.isin(lab, 1 + np.where(sizes * PX * PX >= PHOTO_MIN_AREA)[0])
    return M[R]

def window(R, m):
    """The slices of R's bounding box grown by m pixels (clipped to the image): per-patch work stays inside it."""
    ys, xs = np.where(R)
    return slice(max(ys.min() - m, 0), ys.max() + 1 + m), slice(max(xs.min() - m, 0), xs.max() + 1 + m)

def photo_fill(pc_col, keep, img, cov, R):
    """The photo colours of R's kept pixels, cleaned of specks and glare (median), at the exposure and white balance
    of the surface around the hole (one gain per patch), so a photo taken brighter does not leave a bright spot."""
    ring = ndimage.binary_dilation(R, iterations=6) & cov & ~R
    pc = np.nan_to_num(pc_col)
    if not keep.any(): return np.clip(pc, 0, 1)  # (no photo pixel is used)
    # the median only around the patch (a 5-pixel median needs 2 pixels of margin): same result, not the whole wall
    wy, wx = window(R, 3); Rw = R[wy, wx]
    full = np.zeros(Rw.shape + (3,)); full[Rw] = pc
    for ch in range(3): full[..., ch] = ndimage.median_filter(full[..., ch], size=5)
    pc = full[Rw]
    if keep.any() and ring.sum() >= 20:
        ref = np.median(img[ring], axis=0); got = np.median(pc[keep], axis=0)
        pc = pc * np.clip(ref / np.maximum(got, 1e-3), 0.6, 1.2)
    return np.clip(pc, 0, 1)

def no_glare(pc, keep, img, cov, R):
    """After the exposure match, pixels still far brighter or darker than the surface around (glare on a shiny wall,
    a shadow the patch should not keep) drop back to the carried-in colour."""
    ring = ndimage.binary_dilation(R, iterations=6) & cov & ~R
    if ring.sum() < 20: return keep
    luma = lambda c: c @ np.array([0.299, 0.587, 0.114])
    l = luma(img[ring]); lo, hi = np.percentile(l, 5), np.percentile(l, 95)
    pad = max(0.04, 0.25 * (hi - lo))
    lp = luma(pc)
    return keep & (lp > lo - pad) & (lp < hi + pad)

def smooth_fill(img, cov, R, blur=0):
    """The surface's smooth light and colour over R and round it, solved at a coarser step (no texture)."""
    H, W = R.shape; c = COARSE
    Hc, Wc = -(-H // c), -(-W // c)
    pad = lambda a: np.pad(a, [(0, Hc * c - H), (0, Wc * c - W)] + [(0, 0)] * (a.ndim - 2))
    Rc = pad(R).reshape(Hc, c, Wc, c).any((1, 3))
    covp = pad(cov).reshape(Hc, c, Wc, c); imgp = pad(img).reshape(Hc, c, Wc, c, 3)
    n = covp.sum((1, 3))
    known = np.where((n > 0)[..., None], (imgp * covp[..., None]).sum((1, 3)) / np.maximum(n, 1)[..., None], np.nan)
    known[Rc] = np.nan
    sol = harmonic(Rc | np.isnan(known[..., 0]), known)
    if blur: sol = ndimage.gaussian_filter(sol, (blur / c, blur / c, 0))
    return np.repeat(np.repeat(sol, c, 0), c, 1)[:H, :W]

def wall_fill(img, surf, R, clean):
    """The wall left behind a piece: its light and colour from the same wall just round the spot (the plain part of
    that ring: not a stain, not the piece's shadow), its texture copied in blocks from the plain wall (real plaster
    and paint grain, not noise), so it reads as the wall that is there and not as a painted square."""
    ring = surf & ndimage.binary_dilation(R, iterations=18) & ~R
    if ring.sum() < 200: ring = surf & ndimage.binary_dilation(R, iterations=40) & ~R
    if ring.sum() < 200: return None
    ring_c = clean_floor(img, ring)
    if ring_c.sum() < 0.3 * ring.sum(): ring_c = ring
    base = smooth_fill(img, ring_c, R, blur=8)
    src = clean & ~R
    hp = img - ndimage.gaussian_filter(img, (6, 6, 0))
    q = quilt_fill(hp + 0.5, src, R, B=24, ov=6) if src.sum() > 3000 else None
    tex = (q[0] - 0.5) if q is not None else grain(img, surf, R)
    res = img.copy(); res[R] = np.clip(base[R] + tex[R], 0, 1)
    return res

def coarse_fill(img, cov, R):
    """A big gap: the smooth colour of the surface around it, solved at a coarser step (a full-size solve over a wall
    is slow), with the fine texture of the nearest surface laid over it so it does not look painted."""
    H, W = R.shape; c = COARSE
    Hc, Wc = -(-H // c), -(-W // c)
    pad = lambda a: np.pad(a, [(0, Hc * c - H), (0, Wc * c - W)] + [(0, 0)] * (a.ndim - 2))
    Rc = pad(R).reshape(Hc, c, Wc, c).any((1, 3))
    covp = pad(cov).reshape(Hc, c, Wc, c); imgp = pad(img).reshape(Hc, c, Wc, c, 3)
    n = covp.sum((1, 3))
    known = np.where((n > 0)[..., None], (imgp * covp[..., None]).sum((1, 3)) / np.maximum(n, 1)[..., None], np.nan)
    known[Rc] = np.nan
    sol = harmonic(Rc, known)
    up = np.repeat(np.repeat(sol, c, 0), c, 1)[:H, :W]
    up = ndimage.uniform_filter(up, (c * 2 + 1, c * 2 + 1, 1))
    res = img.copy(); res[R] = up[R] + grain(img, cov, R)[R]
    return np.clip(res, 0, 1)

def grain(img, cov, R):
    """The fine texture of the surface (paint, plaster, speckle) without its light, so a big patch is not a flat
    painted area: fine noise as strong and as coarse as the surface's own, measured on its scanned part. Noise, not a
    copied tile: a copy repeats whatever mark was in it across the patch."""
    hp = img - ndimage.gaussian_filter(img, (6, 6, 0))
    m = cov & ~ndimage.binary_dilation(R, iterations=8)
    if m.sum() < 400: return np.zeros(img.shape)
    sd = np.clip(np.percentile(np.abs(hp[m]), 50, axis=0) * 0.6, 0, 0.015)
    rng = np.random.default_rng(int(R.sum()) % 9973)
    n = ndimage.gaussian_filter(rng.standard_normal(R.shape), 0.8)
    n /= n.std() + 1e-9
    return n[..., None] * sd[None, None] 

def surface_depth(known, R):
    """Offset of the patch from the flat plane at each pixel of R: the scanned surface's own offset at R's edge,
    flowing smoothly across (so the patch meets the scan at its level all round, no step or gap)."""
    Rb = ndimage.binary_dilation(R, iterations=2)
    k = np.where(Rb & ~R, known, np.nan)
    # just the band around the hole: median-cleaned so stray triangles do not pull the patch out
    if np.isnan(k).all(): return np.zeros(R.shape)
    med = np.nanmedian(k)
    # (a wall step beside the gap, a door frame, is a level of its own: kept where it runs on, so the patch slopes
    # from one level to the other and leaves no slit at the step; only a few stray points are pulled to the median)
    off = np.abs(k - med) > 0.03
    lab, n = ndimage.label(off, structure=np.ones((3, 3)))
    if n:
        size = np.bincount(lab.ravel(), minlength=n + 1); size[0] = 0
        stray = off & (size[lab] < STEP_MIN_PX)
    else:
        stray = off
    k = np.where(stray, med, k)
    full = np.full(R.shape + (1,), np.nan); full[..., 0] = np.where(Rb & ~R, k, np.nan)
    ys, xs = np.where(Rb); y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
    c = COARSE
    sub = full[y0:y1:c, x0:x1:c]; Rs = R[y0:y1:c, x0:x1:c] | np.isnan(sub[..., 0])
    sub = np.where(Rs[..., None], np.nan, sub)
    if (~Rs).sum() == 0: return np.full(R.shape, med)
    sol = harmonic(Rs, sub)[..., 0]
    sol = np.where(Rs, sol, sub[..., 0])
    up = np.repeat(np.repeat(sol, c, 0), c, 1)[:y1 - y0, :x1 - x0]
    out = np.full(R.shape, med); out[y0:y1, x0:x1] = ndimage.uniform_filter(up, c)
    return out

def seam_match(fill, img, cov, R):
    """Shift the patch's colours so they meet the surface at its edge without a step (smooth correction)."""
    # worked out only around the patch (the ring is 2 pixels out, its smoothing 2 more): same result, far less work
    wy, wx = window(R, 8)
    out = fill.copy(); out[wy, wx] = seam_match_w(fill[wy, wx], img[wy, wx], cov[wy, wx], R[wy, wx])
    return out

def seam_match_w(fill, img, cov, R):
    ring = ndimage.binary_dilation(R, iterations=2) & cov & ~R
    if not ring.any(): return fill
    # mismatch measured just inside the edge: nearest patch pixel to each ring pixel
    _, (iy, ix) = ndimage.distance_transform_edt(~R, return_indices=True)
    known = np.full(img.shape, np.nan)
    known[ring] = img[ring] - fill[iy[ring], ix[ring]]
    known = ndimage.uniform_filter(np.nan_to_num(known), (5, 5, 1)) / np.maximum(ndimage.uniform_filter(ring.astype(float), 5), 1e-6)[..., None]
    known[~ring] = np.nan
    D = harmonic(R, known)
    return np.clip(fill + D, 0, 1)

def lattice(img, S):
    """The floor's repeat: two shifts (in pixels, sub-pixel) that map the tile or plank pattern onto itself, from the
    masked autocorrelation of the scanned floor's fine detail. None if the floor has no clear repeat."""
    l = img @ np.array([0.299, 0.587, 0.114])
    f = np.where(S, l - ndimage.gaussian_filter(np.where(S, l, l[S].mean()), 12), 0)
    m = S.astype(float)
    H, W = l.shape; sh = (2 * H, 2 * W)
    F = np.fft.rfft2(f, sh); M = np.fft.rfft2(m, sh); F2 = np.fft.rfft2(f * f, sh)
    num = np.fft.irfft2(F * np.conj(F), sh)
    cnt = np.fft.irfft2(M * np.conj(M), sh)
    e = np.fft.irfft2(F2 * np.conj(M), sh)   # energy of the overlapping part
    c = num / np.maximum(e, 1e-9)
    c[cnt < 0.15 * cnt[0, 0]] = 0
    c = np.fft.fftshift(c); cy, cx = H, W
    yy, xx = np.mgrid[-cy:sh[0] - cy, -cx:sh[1] - cx]
    r = np.hypot(yy, xx)
    c[(r < 12) | (r > 220)] = -1
    peaks = (c == ndimage.maximum_filter(c, 7)) & (c > 0.2)
    py, px = np.where(peaks)
    if not len(py): return None
    order = np.argsort(-c[py, px]); py, px = py[order], px[order]
    def sub(y, x):   # parabolic peak
        dy = dx = 0.0
        if 0 < y < sh[0] - 1:
            a, b, d = c[y - 1, x], c[y, x], c[y + 1, x]; den = a - 2 * b + d; dy = 0.5 * (a - d) / den if den < 0 else 0
        if 0 < x < sh[1] - 1:
            a, b, d = c[y, x - 1], c[y, x], c[y, x + 1]; den = a - 2 * b + d; dx = 0.5 * (a - d) / den if den < 0 else 0
        return np.array([y - cy + dy, x - cx + dx])
    s1 = sub(py[0], px[0]); score1 = c[py[0], px[0]]
    # the second: the strongest peak at an angle to the first (the smallest such is the other side of the tile)
    for y, x in zip(py[1:], px[1:]):
        s2 = sub(y, x)
        sinang = abs(s1[0] * s2[1] - s1[1] * s2[0]) / (np.linalg.norm(s1) * np.linalg.norm(s2))
        if sinang > 0.5 and c[y, x] > 0.6 * score1: return s1, s2, float(score1)
    return s1, None, float(score1)

def lattice_fill(img, S, R, L):
    """Fill R with the floor's own pattern continued: each pixel copies the scanned pixel a whole number of repeats
    away (nearest first), so tile edges, grout and plank lines run straight through the patch and meet the scanned
    ones. What no repeat reaches stays in 'todo'."""
    s1, s2, _ = L
    vecs = [(a, b) for a in range(-8, 9) for b in (range(-8, 9) if s2 is not None else [0]) if (a, b) != (0, 0)]
    off = np.array([a * s1 + (b * s2 if s2 is not None else 0) for a, b in vecs])
    off = off[np.argsort(np.linalg.norm(off, axis=1))]
    H, W = R.shape; res = img.copy(); todo = R.copy()
    # as few, as big pieces as possible: each round the one repeat that covers most of what is left, so the pattern
    # inside a piece is one continuous copy (pieces from different repeats side by side read as a staircase)
    for _ in range(8):
        ty, tx = np.where(todo)
        if len(ty) < 4: break
        best, bok, bo = 0, None, None
        for dy, dx in off:
            fy, fx = np.rint(ty + dy).astype(int), np.rint(tx + dx).astype(int)
            ok = (fy >= 0) & (fy < H) & (fx >= 0) & (fx < W)
            ok[ok] &= S[fy[ok], fx[ok]] & ~R[fy[ok], fx[ok]]
            n = int(ok.sum())
            if n > best * 1.15: best, bok, bo = n, ok, (fy, fx)
        if best < max(4, 0.03 * len(ty)): break
        # only solid parts of that copy
        M = np.zeros(R.shape, bool); M[ty[bok], tx[bok]] = True
        M = ndimage.binary_opening(M, iterations=2) & M
        sel = M[ty, tx]
        if not sel.any(): break
        fy, fx = bo
        res[ty[sel], tx[sel]] = img[fy[sel], fx[sel]]; todo[ty[sel], tx[sel]] = False
    return res, todo

def clean_floor(img, S, strict=False):
    """The plain floor (or wall): scanned floor whose colour is the floor's own (not a cable, a sock, a dark smear or a piece's
    shadow), in solid areas. Fills copy only from here."""
    if S.sum() < 100: return S
    l = img @ np.array([0.299, 0.587, 0.114])
    loc = ndimage.median_filter(np.where(S, l, np.nan_to_num(np.median(l[S]))), 41)
    dev = np.abs(l - loc)
    lim = max(float(np.percentile(dev[S], 80)) * 1.5, 0.05)
    C = S & (dev < lim)
    # and of the surface's own hue: a blanket, a rug or a bag lying on the floor is not the floor
    ch = np.stack([img[..., 0] - img[..., 1], img[..., 2] - img[..., 1]], -1)
    med = np.median(ch[C], axis=0) if C.sum() > 50 else np.median(ch[S], axis=0)
    cd = np.linalg.norm(ch - med, axis=-1)
    C &= cd < max(float(np.percentile(cd[C], 75)) * 1.8, 0.03) if C.sum() > 50 else True
    if strict and C.sum() > 500:
        # the floor: also of its usual light and hue overall (not a shadow pool, a grey blanket's edge, a white sock)
        # hue as shares of the light (a dark blue and a dark brown differ little in plain differences)
        ch = img / np.maximum(img.sum(-1, keepdims=True), 1e-3)
        lc, cc = l[C], ch[C]
        lm, cmed = np.median(lc), np.median(cc, axis=0)
        lmad = max(float(np.percentile(np.abs(lc - lm), 80)), 0.02)
        cmad = max(float(np.percentile(np.linalg.norm(cc - cmed, axis=-1), 80)), 0.01)
        C &= (np.abs(l - lm) < min(2.0 * lmad, 0.2)) & (np.linalg.norm(ch - cmed, axis=-1) < min(2.0 * cmad, 0.05))
    C = ndimage.binary_opening(C, iterations=2)
    return ndimage.binary_erosion(C, iterations=1)

def quilt_fill(img, S, R, B=24, ov=6, seed=0):
    """Fill R with blocks of plain surface (S) laid edge to edge, each picked to agree with what is already round it
    and blended over a narrow overlap: the floor's own grain and plank lines, no flat smear and no repeated stamp."""
    H, W = R.shape
    step = B - ov
    # candidate source blocks: wholly plain surface, outside the gap
    ok = S & ~R
    ii = ndimage.uniform_filter(ok.astype(np.float32), B, mode='constant')
    cy, cx = np.where(ii[B // 2:H - B // 2 + 1:3, B // 2:W - B // 2 + 1:3] > 0.8)
    if len(cy) < 8: return None
    sy, sx = cy * 3, cx * 3
    # (the odd pixel in a block that is not plain takes its nearest plain neighbour's colour)
    _, (ny, nx) = ndimage.distance_transform_edt(~ok, return_indices=True)
    src = img[ny, nx]
    blocks = np.stack([src[y:y + B, x:x + B] for y, x in zip(sy, sx)]).astype(np.float32)
    rng = np.random.default_rng(seed)
    out = img.copy().astype(np.float32); have = (~R).copy() & ok
    wsum = np.zeros((H, W), np.float32); acc = np.zeros((H, W, 3), np.float32)
    ramp = np.minimum(1, (np.arange(B) + 1) / (ov + 1)); ramp = np.minimum(ramp, ramp[::-1])
    wt = np.outer(ramp, ramp).astype(np.float32)
    ys, xs = np.where(R)
    for y0 in range(max(0, ys.min() - ov), ys.max() + 1, step):
        for x0 in range(max(0, xs.min() - ov), xs.max() + 1, step):
            y1, x1 = min(H, y0 + B), min(W, x0 + B)
            r = R[y0:y1, x0:x1]
            if not r.any(): continue
            h, w = y1 - y0, x1 - x0
            k = have[y0:y1, x0:x1] | (wsum[y0:y1, x0:x1] > 0)
            if k.sum() > 20:
                cur = np.where((wsum[y0:y1, x0:x1] > 0)[..., None], acc[y0:y1, x0:x1] / np.maximum(wsum[y0:y1, x0:x1], 1e-6)[..., None], out[y0:y1, x0:x1])
                cand = blocks[:, :h, :w]
                e = (((cand - cur[None]) ** 2).sum(-1) * k[None]).sum((1, 2)) / k.sum()
                best = np.argsort(e)[:6]
                b = cand[rng.choice(best)]
            else:
                b = blocks[rng.integers(len(blocks)), :h, :w]
            ww = wt[:h, :w]
            acc[y0:y1, x0:x1] += b * ww[..., None]; wsum[y0:y1, x0:x1] += ww
    got = R & (wsum > 0)
    out[got] = acc[got] / wsum[got][:, None]
    return out, R & ~got

def lattice_quilt(img, S, R, L, B=32, ov=6, seed=0, base=None):
    """Fill R with whole pieces of the real floor moved by a whole number of repeats (tile or plank: L), so grout and
    plank lines keep their place and run straight through the patch. Each block takes, of all such copies of plain
    floor, the one that best agrees with what is already round it; the blocks are joined along the seam where they
    differ least (no blend, so the lines stay sharp)."""
    s1, s2, _ = L
    H, W = R.shape
    ok = S & ~R
    full = ndimage.uniform_filter(ok.astype(np.float32), B, mode='constant') > 0.95   # block centre -> (nearly) wholly plain
    # (the odd pixel in a block that is not plain takes its nearest plain neighbour's colour)
    _, (qy, qx) = ndimage.distance_transform_edt(~ok, return_indices=True)
    srcimg = img[qy, qx].astype(np.float32)
    # the light: a block copied from a brighter part of the floor is brought to the light where it goes
    sm = ndimage.uniform_filter(srcimg, (B, B, 1))
    # and no block with a stain, a shadow or a sock in it: its darkest and brightest bits stay near its own average
    lq = srcimg @ np.array([0.299, 0.587, 0.114], np.float32)
    rel = lq / np.maximum(sm @ np.array([0.299, 0.587, 0.114], np.float32), 1e-3)
    lo = -ndimage.maximum_filter(-rel, B); hi = ndimage.maximum_filter(rel, B)
    spread = hi - lo
    full_loose = full.copy()
    if full.any(): full &= spread <= np.percentile(spread[full], 50)
    na = int(min(60, max(H, W) / max(np.linalg.norm(s1), 1)))
    nb = int(min(60, max(H, W) / max(np.linalg.norm(s2), 1))) if s2 is not None else 0
    if s2 is None or np.linalg.norm(s2) > 3 * np.linalg.norm(s1):
        # planks: the pattern repeats across them every s1 and runs on along them (a long s2 is the plank joints)
        e = np.array([-s1[1], s1[0]]) / max(np.linalg.norm(s1), 1e-6)
        shifts = np.array([a * s1 + t * e for a in range(-na, na + 1) for t in range(-max(H, W), max(H, W) + 1, 3) if (a, t) != (0, 0)])
    else:
        shifts = np.array([a * s1 + b * s2 for a in range(-na, na + 1) for b in range(-nb, nb + 1) if (a, b) != (0, 0)])
    if not len(shifts): return None
    shifts = np.rint(shifts).astype(int)
    out = img.astype(np.float32).copy(); have = ok.copy()
    done = np.zeros((H, W), bool)
    rng = np.random.default_rng(seed)
    step = B - ov
    ys, xs = np.where(R)
    lum = lambda a: a @ np.array([0.299, 0.587, 0.114], np.float32)
    for y0 in range(max(0, ys.min() - ov), ys.max() + 1, step):
        for x0 in range(max(0, xs.min() - ov), xs.max() + 1, step):
            y1, x1 = min(H, y0 + B), min(W, x0 + B)
            r = R[y0:y1, x0:x1]
            if not r.any(): continue
            h, w = y1 - y0, x1 - x0
            cyc, cxc = y0 + h // 2, x0 + w // 2
            sy, sx = cyc + shifts[:, 0], cxc + shifts[:, 1]
            inb = (sy - h // 2 >= 0) & (sy - h // 2 + h <= H) & (sx - w // 2 >= 0) & (sx - w // 2 + w <= W)
            cand = np.where(inb)[0]
            c0 = cand
            cand = c0[full[np.clip(sy[c0], 0, H - 1), np.clip(sx[c0], 0, W - 1)]]
            if not len(cand): cand = c0[full_loose[np.clip(sy[c0], 0, H - 1), np.clip(sx[c0], 0, W - 1)]]
            if not len(cand): continue
            known = (have | done)[y0:y1, x0:x1]
            cur = out[y0:y1, x0:x1]
            tb = base[cyc, cxc] if base is not None else None
            def gain_at(c, oy, ox):
                if tb is None: return 1.0
                return np.clip(tb / np.maximum(sm[oy + h // 2, ox + w // 2], 1e-3), 0.7, 1.4).astype(np.float32)
            if len(cand) > 400: cand = rng.choice(cand, 400, replace=False)
            if known.sum() > 10:
                errs = []
                for c in cand:
                    oy, ox = sy[c] - h // 2, sx[c] - w // 2
                    g = gain_at(c, oy, ox)
                    d = ((srcimg[oy:oy + h, ox:ox + w] * g - cur) ** 2).sum(-1)
                    errs.append(d[known].mean())
                order = np.argsort(errs); c = cand[order[rng.integers(min(3, len(order)))]]
            else:
                c = cand[rng.integers(len(cand))]
            oy, ox = sy[c] - h // 2, sx[c] - w // 2
            src = srcimg[oy:oy + h, ox:ox + w] * gain_at(c, oy, ox)
            # where the block meets what is there: cut along the least-difference path (top and left overlaps)
            take = r | ~known
            if known.any():
                diff = lum(np.abs(src - cur))
                cut = np.ones((h, w), bool)
                if (known[:ov]).any() and h > ov:   # top overlap: per column, the row of least difference
                    rows = np.argmin(np.where(known[:ov], diff[:ov], 9), 0)
                    for x in range(w): cut[:rows[x], x] = False
                if (known[:, :ov]).any() and w > ov:
                    cols = np.argmin(np.where(known[:, :ov], diff[:, :ov], 9), 1)
                    for y in range(h): cut[y, :cols[y]] = False
                take = (take & cut) | (r & ~known)
            sel = take & (R[y0:y1, x0:x1] | done[y0:y1, x0:x1])
            out[y0:y1, x0:x1][sel] = src[sel]
            done[y0:y1, x0:x1] |= sel & R[y0:y1, x0:x1]
    return out, R & ~done

def lattice_quilt_aligned(img, S, R, L, base=None):
    """lattice_quilt in the pattern's own frame: turned so the planks (or tile rows) run along the image rows, the
    blocks then follow the planks and tiles instead of cutting across them as a checkerboard."""
    s1, s2, sc = L
    ang = np.degrees(np.arctan2(s1[1], s1[0]))   # s1 -> along +y (rows across the planks)
    rot = lambda a, order, cval=0: ndimage.rotate(a, -ang, reshape=True, order=order, mode='constant', cval=cval)
    th = np.radians(-ang); Rm = np.array([[np.cos(th), -np.sin(th)], [np.sin(th), np.cos(th)]])
    # (rotation of the (y, x) shift vectors the same way ndimage turns the image)
    tv = lambda v: None if v is None else np.array([v[0] * np.cos(np.radians(ang)) - v[1] * np.sin(np.radians(ang)) * -1, 0]) if False else v
    H, W = R.shape
    img_r = np.stack([rot(img[..., k], 1) for k in range(3)], -1)
    S_r = rot(S.astype(np.float32), 0) > 0.5; R_r = rot(R.astype(np.float32), 0) > 0.5
    base_r = None if base is None else np.stack([rot(base[..., k], 1) for k in range(3)], -1)
    n1 = np.linalg.norm(s1)
    if s2 is not None:
        # s2 in the new frame: its parts along and across s1
        u1 = s1 / n1; along = float(s2 @ u1); across = float(s2[0] * -u1[1] + s2[1] * u1[0])
        s2r = np.array([along, across])
    else: s2r = None
    q = lattice_quilt(img_r, S_r, R_r, (np.array([n1, 0.0]), s2r, sc), base=base_r)
    if q is None: return None
    out_r, todo_r = q
    # back: turn the filled image back and crop to the original frame
    back = lambda a, order: ndimage.rotate(a, ang, reshape=True, order=order, mode='constant')
    def crop(a):
        y0 = (a.shape[0] - H) // 2; x0 = (a.shape[1] - W) // 2
        return a[y0:y0 + H, x0:x0 + W]
    out = np.stack([crop(back(out_r[..., k], 1)) for k in range(3)], -1)
    done = crop(back((R_r & ~todo_r).astype(np.float32), 1)) > 0.99
    res = img.astype(np.float32).copy(); res[R & done] = out[R & done]
    return res, R & ~done

def floor_fill(img, S, R, L):
    """A floor gap: the floor's repeat continued if it has one, else the nearby floor carried in (S: plain floor)."""
    if L is None: return carry_in(img, S, R)
    res, todo = lattice_fill(img, S, R, L)
    if todo.any():
        res2 = carry_in(img, S, todo)
        res[todo] = res2[todo]
    return res

def marks_around(img, S, R, pc, plain=None, hue_only=False, reach=120):
    """The ring just outside a piece's spot that still carries the piece (its colour smeared onto the floor, its
    contact shadow): pixels there that differ clearly from the surface a little further out. Joined to the spot.
    With plain (the floor's own plain surface): a wider ring, measured against the whole floor's own colour (what
    lay on the floor round a piece, a blanket's edge or clothes, is not floor however far it spreads)."""
    if plain is not None and plain.sum() > 2000:
        band = ndimage.binary_dilation(R, iterations=reach) & ~R & S
        q = img[plain]
        med = np.median(q, axis=0); mad = np.maximum(np.percentile(np.abs(q - med), 95, axis=0), 0.04)
        ch = lambda c: c / np.maximum(c.sum(-1, keepdims=True), 1e-3)
        cm = np.median(ch(q), axis=0); cmad = max(float(np.percentile(np.abs(ch(q) - cm).max(-1), 95)), 0.02)
        hue_off = np.abs(ch(img) - cm).max(-1) > max(1.5 * cmad, 0.04 if hue_only else 0)
        # (on a wall only the piece's own hue smeared onto it counts: light and shade vary along a wall)
        off = hue_off if hue_only else (np.abs(img - med) > 1.3 * mad).any(-1) | hue_off
        off = ndimage.binary_opening(off, iterations=1)
        mark = band & off
        lab, n = ndimage.label(mark | R)
        keep = np.isin(lab, np.unique(lab[R]))
        out = R | (mark & keep)
        out |= ndimage.binary_dilation(R, iterations=2) & S
        return ndimage.binary_closing(out, iterations=2)
    band = ndimage.binary_dilation(R, iterations=10) & ~R & S
    ref = ndimage.binary_dilation(R, iterations=30) & ~ndimage.binary_dilation(R, iterations=12) & S & (pc < 0)
    if ref.sum() < 100 or not band.any(): return R
    med = np.median(img[ref], axis=0)
    dev = np.abs(img[ref] - med); mad = np.maximum(np.percentile(dev, 90, axis=0), 0.03)
    off = (np.abs(img - med) > 1.2 * mad).any(-1)
    mark = band & off
    lab, n = ndimage.label(mark | R)
    keep = np.isin(lab, np.unique(lab[R]))
    out = R | (mark & keep)
    out |= ndimage.binary_dilation(R, iterations=2) & S   # the outline itself
    return ndimage.binary_closing(out, iterations=2)

CREVICE = 14         # px
CREVICE_DARK = 0.55  # of the light of the wall a little further out
def rim_light(img, S, R):
    """The light of the wall a little outside the spot R, carried to every pixel, and how far it was carried."""
    near = ndimage.binary_dilation(R, iterations=CREVICE)
    out = S & ndimage.binary_dilation(R, iterations=CREVICE + 25) & ~near
    if not R.any() or out.sum() < 200: return None
    Y = img @ np.array([0.3, 0.59, 0.11])
    w = ndimage.gaussian_filter(out.astype(float), 6)
    Ys = ndimage.gaussian_filter(Y * out, 6) / np.maximum(w, 1e-6)
    d, (iy, ix) = ndimage.distance_transform_edt(~out, return_indices=True)
    return Ys[iy, ix], d
def with_crevice(img, S, R):
    """The spot with the black shadow beside it: the narrow dark strip between a tall piece and the wall it stands
    against, far darker than the wall just past it. Left there it is a torn black edge once the piece has moved."""
    rl_ = rim_light(img, S, R)
    if rl_ is None: return R
    near = ndimage.binary_dilation(R, iterations=CREVICE)
    dark = near & ~R & S & (img @ np.array([0.3, 0.59, 0.11]) < CREVICE_DARK * rl_[0]) & (rl_[1] < 2 * CREVICE)
    dark = ndimage.binary_closing(dark, iterations=1) & ~R & S
    lab, _ = ndimage.label(dark | R)
    dark &= np.isin(lab, np.unique(lab[R]))
    return R | (ndimage.binary_dilation(dark, iterations=2) & near)

# The floor at the feet of the person scanning: a photo taken almost straight down shows their shoes and their shadow on
# it, and no other photo has the spot clean (so it cannot be relit, it is laid anew like a gap). Such a photo colours
# floor right under the camera and is clearly darker there than the floor round it from the other photos.
FEET_NEAR = 0.4      # m: mean distance on the floor from the camera to what the photo colours
FEET_DARK = 0.92     # of the light of the floor round it
def feet_photos(P, on, X, col, rep):
    """The floor triangles coloured from such a photo."""
    lum = col @ np.array([0.299, 0.587, 0.114])
    ph = TC[rep]; out = np.zeros(len(T), bool)
    flat = ~np.isnan(lum) & (piece_of[rep] < 0)
    for ci in np.unique(ph[flat]):
        c = cam_of.get(kfs[ci]['textureFile'])
        m = flat & (ph == ci)
        if c is None or m.sum() < 400: continue
        far = np.hypot(X[m, 0] - c['pos'][0], X[m, 2] - c['pos'][2]).mean()
        if far > FEET_NEAR: continue
        mid = X[m].mean(0)
        near = flat & (ph != ci) & (np.hypot(X[:, 0] - mid[0], X[:, 2] - mid[2]) < 1.2)
        if near.sum() < 400: continue
        share = np.median(lum[m]) / max(np.median(lum[near]), 1e-3)
        print('feet?', c['file'], 'distance', round(float(far), 2), 'light', round(float(share), 2), flush=True)
        if share < FEET_DARK: out |= on & (TC == ci) & (piece_of < 0)
    return out

# What is left of things lying flat at a piece's edge (a mat's rim, a sheet of paper, a bag's corner) was scanned as
# floor. Small bits of another colour than the floor that touch a piece's spot, and small islands between the spots with
# no plain floor in them, go with that piece.
FLOOR_OFF = 0.06     # how far off the floor's hue (share of red, green, blue)
FLOOR_BIT_M2 = 0.06; FLOOR_TOUCH = 3; FLOOR_NEAR = 30    # px
def floor_scraps(P, pi, img, cov_all, CLEAN, depth_known, bu, bv, repb, nb):
    mine = [p for p in patches if p['plane'] is P and p['name'].startswith('piece__')]
    if not mine or CLEAN.sum() < 500: return
    U = np.zeros(cov_all.shape, bool)
    for p in patches:
        if p['plane'] is P: U |= p['R']
    left = cov_all & ~U
    hue = ndimage.gaussian_filter(img * left[..., None], (1, 1, 0)); hue = hue / (hue.sum(-1, keepdims=True) + 0.02)
    ref = np.median(hue[CLEAN & left] if (CLEAN & left).sum() > 300 else hue[left], axis=0)
    off = left & (np.abs(hue - ref).max(-1) > FLOOR_OFF)
    off = ndimage.binary_closing(off, iterations=2) & left
    dist = np.stack([ndimage.distance_transform_edt(~p['R']) for p in mine])
    near, who = dist.min(0), dist.argmin(0)
    bits = []
    lab, n = ndimage.label(off)
    for k in range(1, n + 1):
        m = lab == k
        if 8 <= m.sum() <= FLOOR_BIT_M2 * 1e4 and near[m].min() <= FLOOR_TOUCH: bits.append(m)
    lab, n = ndimage.label(left)
    for k in range(1, n + 1):
        m = lab == k
        if m.sum() <= FLOOR_BIT_M2 * 1e4 and near[m].min() <= FLOOR_NEAR and (CLEAN & m).sum() < 0.4 * m.sum(): bits.append(m)
    got = 0
    for m in bits:
        p = mine[np.bincount(who[m & (near == near[m].min())]).argmax()]
        m = ndimage.binary_dilation(m, iterations=2)
        take = (nb > 0) & (np.bincount(repb, weights=m[bv, bu], minlength=len(T)) >= 0.5 * nb)
        if not take.any(): continue
        ghost_extra.setdefault(piece_ids.index(p['name'].split('__')[1]), set()).update(np.where(take)[0].tolist())
        R = p['R'] | m; tk = take[repb]; R[bv[tk], bu[tk]] = True
        surf = p['cov'] & ~R
        p.update(R=R, cov=surf, depth=surface_depth(np.where(surf, depth_known, np.nan), R) + LIFT); got += int(m.sum())
    print('floor scraps', len(bits), 'bits', round(got * 1e-4, 2), 'm2 go with a piece', flush=True)

# What a piece leaves on a wall: a part of it scanned flat against the wall (a chair's back on a curtain: the piece's own
# colour, not the wall's, joined to its spot), and the black inside of a shelf, scanned as a sheet behind the wall.
WALL_OFF = 0.10; WALL_BIT_M2 = 0.15; WALL_TOUCH = 0.08    # hue; size; share of its edge on the piece's spot
DARK_BIT_M2 = 0.25; DARK_Y = 0.12; DARK_IN = 0.5          # size; light; share of its edge within the pieces' spots
PART_PX = 600; SHADE_WIDE = 4; SHADE_REACH = 40; SHADE = 0.72; FLECK_REACH = 25; FLECK_HUE = 0.10    # px; share of the wall's light; px; how coloured
piece_parts = {}      # piece -> triangles of the scan that are a part of it (a chair's back): piece_parts.py adds them to its model
dark_wall = {}        # wall -> (pixels, colours) seen past a piece: what the wall there really looks like
def wall_scraps(P, img, cov_all, d, depth_known):
    mine = [p for p in patches if p['plane'] is P and p['name'].startswith('piece__')]
    if not mine: return
    U = np.zeros(cov_all.shape, bool)
    for p in mine: U |= p['R']
    ring = lambda m: ndimage.binary_dilation(m, iterations=3) & ~m
    Hp, Wp = cov_all.shape
    free = ~is_fill & (piece_of < 0) & (ghost_of < 0) & (d > -0.35) & (d < 0.15)
    X, col, rp = sample_tris(free, spacing=0.008)
    qu = ((X - P['origin']) @ P['u'] / PX).astype(int); qv = ((X - P['origin']) @ P['v'] / PX).astype(int)
    ok = (qu >= 0) & (qu < Wp) & (qv >= 0) & (qv < Hp)
    qu, qv, rp, Y = qu[ok], qv[ok], rp[ok], np.nan_to_num(col[ok] @ np.array([0.3, 0.59, 0.11]))
    nq = np.bincount(rp, minlength=len(T))
    hue = lambda c: c / (c.sum(-1, keepdims=True) + 0.02)
    H = hue(ndimage.gaussian_filter(img, (1, 1, 0))); hq = hue(np.nan_to_num(col[ok]))
    bits = []; flecks = []      # (flecks: hidden with the piece, never made a part of its model)
    for p in mine:
        _, pcol, _ = sample_tris(piece_of == piece_ids.index(p['name'].split('__')[1]), spacing=0.02)
        pcol = pcol[np.nan_to_num(pcol.sum(-1)) > 0.3]
        zone = cov_all & ~U & ndimage.binary_dilation(p['R'], iterations=70)
        if len(pcol) < 50 or zone.sum() < 500: continue
        ph = hue(pcol[np.random.choice(len(pcol), min(len(pcol), 2000), replace=False)])
        ref = np.median(H[zone], axis=0); off = zone & (np.abs(H - ref).max(-1) > WALL_OFF)
        lab, n = ndimage.label(ndimage.binary_closing(off, iterations=4) & ~U)
        for k in range(1, n + 1):
            m = lab == k
            if not 40 <= m.sum() <= WALL_BIT_M2 * 1e4: continue
            r = ring(m)
            if (r & p['R']).sum() < WALL_TOUCH * r.sum(): continue
            h = H[m & off]; h = h[:: max(1, len(h) // 300)]
            own = (np.abs(h[:, None] - ph[None]).max(-1) < 0.04).mean(1) > 0.03
            if own.mean() >= 0.5: bits.append((p, ndimage.binary_fill_holes(ndimage.binary_dilation(m, iterations=2)), ref))
        # single flecks of the piece's own strong colour close round its spot
        fl = ndimage.binary_dilation(p['R'], iterations=FLECK_REACH)[qv, qu] & (np.abs(hq - ref).max(-1) > WALL_OFF) & (np.ptp(hq, axis=1) > FLECK_HUE) & (Y > 0.15)
        if fl.any():
            ph2 = ph[np.ptp(ph, axis=1) > FLECK_HUE]; i = np.where(fl)[0]
            if len(ph2) > 20:
                from scipy.spatial import cKDTree
                i = i[cKDTree(ph2).query(hq[i], k=10)[0][:, -1] < 0.08]
                m = np.zeros((Hp, Wp), bool); m[qv[i], qu[i]] = True
                if m.any() and m.sum() < WALL_BIT_M2 * 1e4: bits.append((p, m, ref)); flecks.append(id(m))
    # the piece's shadow smeared along its spot: clearly darker than the wall further out, and ending there
    far = cov_all & ndimage.binary_dilation(U, iterations=2 * SHADE_REACH + 10) & ~ndimage.binary_dilation(U, iterations=SHADE_REACH)
    if far.sum() > 500:
        Yi = ndimage.gaussian_filter(img, (1, 1, 0)) @ np.array([0.3, 0.59, 0.11])
        w = ndimage.gaussian_filter(far.astype(float), 8); Yf = ndimage.gaussian_filter(Yi * far, 8) / np.maximum(w, 1e-6)
        dist_far, (iy, ix) = ndimage.distance_transform_edt(~far, return_indices=True); Yf = Yf[iy, ix]
        du = ndimage.distance_transform_edt(~U)
        sh = cov_all & ~U & (du <= SHADE_REACH) & (dist_far < 1.5 * SHADE_REACH) & (Yi < SHADE * Yf)
        sd = (du[qv, qu] <= SHADE_REACH) & ~U[qv, qu] & (dist_far[qv, qu] < 1.5 * SHADE_REACH) & (Y < SHADE * Yf[qv, qu])
        # black bits standing off the wall (torn edges of the gap behind a wardrobe), however small; dark lines on the
        # wall itself (pipes, seams) stay
        stand = np.zeros((Hp, Wp), bool); sb = (du[qv, qu] <= SHADE_REACH) & ~U[qv, qu] & (np.abs((X[ok] - P['origin']) @ P['n']) > 0.03) & (Y < 0.4 * Yf[qv, qu])
        stand[qv[sb], qu[sb]] = True
        # (a small pale thing of another hue on the wall, a socket or a switch, stays, with the wall just round it)
        hw = H[far]; hw = np.median(hw[:: max(1, len(hw) // 20000)], axis=0)
        lab, n = ndimage.label(cov_all & ~U & (np.abs(H - hw).max(-1) > 0.04) & (Yi > 0.6 * Yf))
        size = np.bincount(lab.ravel()); keep = (size >= 20) & (size <= 500); keep[0] = False
        keep = ndimage.binary_dilation(keep[lab], iterations=8)
        sh = ndimage.binary_closing(sh, iterations=1) & ~U & ~keep
        # only a wide shadow, without the thin lines that run out of it
        sh &= ndimage.binary_dilation(ndimage.binary_opening(sh | U, iterations=SHADE_WIDE) & ~U & sh, iterations=2)
        black = stand
        lab, n = ndimage.label((sh | ndimage.binary_closing(stand, iterations=1)) & ~U)
        for k in range(1, n + 1):
            m = lab == k
            if m.sum() < 4 or m.sum() > WALL_BIT_M2 * 1e4 or du[m].min() > (12 if (black & m).sum() > 0.5 * m.sum() else 1.5): continue
            if (m & (du > SHADE_REACH - 3)).sum() > 0.08 * m.sum(): continue     # runs on: the wall itself is dark
            bits.append((max(mine, key=lambda p: (ring(m) & p['R']).sum()), ndimage.binary_dilation(m, iterations=1), 'shade'))
    dark = np.zeros((Hp, Wp), bool); dark[qv[Y < DARK_Y], qu[Y < DARK_Y]] = True
    light = np.zeros((Hp, Wp), bool); light[qv[Y >= DARK_Y], qu[Y >= DARK_Y]] = True
    lab, n = ndimage.label(ndimage.binary_closing(dark, iterations=1) & ~U & ~light)
    for k in range(1, n + 1):
        m = lab == k
        if not 40 <= m.sum() <= DARK_BIT_M2 * 1e4: continue
        r = ring(m)
        if (r & U).sum() < DARK_IN * r.sum(): continue
        bits.append((max(mine, key=lambda p: (r & p['R']).sum()), ndimage.binary_dilation(m, iterations=2), None))
    for p, m, ref in bits:
        kind = ref if isinstance(ref, str) else 'dark' if ref is None else 'part'
        # (round a part, the single flecks of its colour too)
        on_it = m[qv, qu] & (Y < 2 * DARK_Y) if kind == 'dark' else m[qv, qu] if kind == 'shade' else m[qv, qu] | (ndimage.binary_dilation(m, iterations=12)[qv, qu] & (np.abs(hq - ref).max(-1) > WALL_OFF) & (Y > 0.1))
        take = (nq > 0) & (np.bincount(rp, weights=on_it, minlength=len(T)) >= 0.4 * nq)
        if not take.any(): continue
        who = piece_ids.index(p['name'].split('__')[1])
        ghost_extra.setdefault(who, set()).update(np.where(take)[0].tolist())
        if kind == 'part' and id(m) not in flecks and m.sum() >= PART_PX and np.median(Y[take[rp]]) > 0.2:
            # (its own colour only: the curtain showing between the slats of a chair's back stays behind)
            own_px = (np.abs(hq - ref).max(-1) > 0.6 * WALL_OFF) & (Y > 0.05)
            mine_t = take & (np.bincount(rp, weights=own_px, minlength=len(T)) >= 0.5 * nq)
            piece_parts.setdefault(who, set()).update(np.where(mine_t)[0].tolist())
        if kind == 'dark':
            # a dark sheet behind the wall's plane is the wall itself, seen past the piece: the fill takes its colour
            b = m[qv, qu] & (Y < DARK_Y) & (((X[ok] - P['origin']) @ P['n']) < -0.05)
            if b.sum() > 200:
                a_, c_ = np.zeros((Hp, Wp, 3)), np.zeros((Hp, Wp))
                np.add.at(a_, (qv[b], qu[b]), np.nan_to_num(col[ok][b])); np.add.at(c_, (qv[b], qu[b]), 1)
                _, (jy, jx) = ndimage.distance_transform_edt(c_ == 0, return_indices=True)
                dark_wall.setdefault(P['kind'], []).append((ndimage.binary_closing(c_ > 0, iterations=3), (a_ / np.maximum(c_, 1)[..., None])[jy, jx]))
        tk = take[rp]; R = p['R'] | m; R[qv[tk], qu[tk]] = True
        new = R & ~p['R']; surf = p['cov'] & ~R
        im = p['img'].copy()
        _, (iy, ix) = ndimage.distance_transform_edt(new, return_indices=True); im[new] = im[iy[new], ix[new]]
        p.update(R=R, cov=surf, img=im, depth=surface_depth(np.where(surf, depth_known, np.nan), R) + LIFT)
        print('wall scrap', P['kind'], kind, round(m.sum() * 1e-4, 3), 'm2 with', p['name'], flush=True)

backing = {}
patches = []
plane_dbg = {}; floor_dbg = None; plane_src = {}
# each triangle's own surface: the plane it lies closest to (facing along it, within the plane's extent), so a spot
# on one wall never takes triangles of the wall next to it
best_d = np.full(len(T), np.inf); best_plane = np.full(len(T), -1)
for pi, P in enumerate(planes):
    dd = np.abs((ctr - P['origin']) @ P['n'])
    cu = (ctr - P['origin']) @ P['u']; cv = (ctr - P['origin']) @ P['v']
    okp = (np.abs(nrm @ P['n']) > 0.35) & (dd < 0.15) & (cu >= -0.02) & (cu <= P['size'][0] + 0.02) & (cv >= -0.02) & (cv <= P['size'][1] + 0.02)
    b = okp & (dd < best_d); best_d[b] = dd[b]; best_plane[b] = pi
# Each surface (with its AI and fine fill) in its own process; this one adds up what they found.
def note(name, data):
    (out / (name + '.tmp')).write_bytes(pickle.dumps(data)); (out / (name + '.tmp')).rename(out / name)
def noted(name, pid):
    """What a surface's process wrote; None if it stopped without writing it."""
    while not (out / name).exists():
        if pid in ended or os.waitpid(pid, os.WNOHANG)[0]:
            ended.add(pid)
            if not (out / name).exists(): return None
        time.sleep(0.05)
    data = pickle.loads((out / name).read_bytes()); (out / name).unlink(); return data
kids = {}; ended = set(); MINE = None      # MINE: the one surface this process does (None: all of them)
ghosts_before = {n: set(st) for n, st in ghost_extra.items()}
if PAR:
    for f in out.glob('part_*'): f.unlink()
    sys.stdout.flush()
    for pi in range(len(planes)):
        kid = os.fork()
        if not kid: MINE = pi; kids = {}; break
        kids[pi] = kid
    if MINE is not None:
        def stopped(*e): traceback.print_exception(*e); sys.stdout.flush(); sys.stderr.flush(); os._exit(1)
        sys.excepthook = stopped       # (never on into what the parent does)
for pi, P in enumerate(planes):
    if kids or MINE not in (None, pi): continue
    np.random.seed(pi + 1)      # the same points whether the surfaces are done in turn or at once
    Wp, Hp = (P['size'] / PX).astype(int) + 1
    gu, gv = np.meshgrid((np.arange(Wp) + 0.5) * PX, (np.arange(Hp) + 0.5) * PX)
    P3 = P['origin'][None, None] + gu[..., None] * P['u'] + gv[..., None] * P['v']
    if P['kind'] in ('floor', 'ceiling'):
        inside = inside_poly(P3[..., 0].ravel(), P3[..., 2].ravel()).reshape(Hp, Wp)
        # a little past the outline, under the walls: the floor and the wall patches then meet with no slit between
        # (the outline and the fitted walls differ by a few cm; what lies past them is behind the wall anyway)
        inside = ndimage.binary_dilation(inside, iterations=8)
    else:
        inside = np.ones((Hp, Wp), bool)
    # the scanned surface on this plane, as an image
    d = (ctr - P['origin']) @ P['n']
    facing = np.abs(nrm @ P['n']) > 0.8
    on = facing & (np.abs(d) < ON_PLANE) & ~is_fill
    X, col, rep = sample_tris(on)
    pu = ((X - P['origin']) @ P['u'] / PX).astype(int); pv = ((X - P['origin']) @ P['v'] / PX).astype(int)
    okp = (pu >= 0) & (pu < Wp) & (pv >= 0) & (pv < Hp)
    pu, pv, col, rep = pu[okp], pv[okp], col[okp], rep[okp]
    acc = np.zeros((Hp, Wp, 3)); cnt = np.zeros((Hp, Wp))
    good = ~np.isnan(col[:, 0])
    np.add.at(acc, (pv[good], pu[good]), col[good]); np.add.at(cnt, (pv[good], pu[good]), 1)
    # how far the scanned surface stands off the flat plane, per pixel: patches follow it, so they meet its edge level
    dacc = np.zeros((Hp, Wp)); dcnt = np.zeros((Hp, Wp))
    np.add.at(dacc, (pv, pu), (X[okp] - P['origin']) @ P['n']); np.add.at(dcnt, (pv, pu), 1)
    depth_known = np.where(dcnt > 0, dacc / np.maximum(dcnt, 1), np.nan)
    cov_all = np.zeros((Hp, Wp), bool); cov_all[pv, pu] = True
    cov_all = ndimage.binary_closing(cov_all, iterations=1) | cov_all
    # what the scan already shows at this spot, whatever way it faces and also behind the plane (a wall scanned a few
    # cm off the fitted plane, a bowed wall, a window recess): a patch must never come in front of it
    near_any = (d > -0.35) & (d < FRONT[0]) & ~is_fill
    Xa, _, _ = sample_tris(near_any, spacing=0.008)
    au = ((Xa - P['origin']) @ P['u'] / PX).astype(int); av = ((Xa - P['origin']) @ P['v'] / PX).astype(int)
    oka = (au >= 0) & (au < Wp) & (av >= 0) & (av < Hp)
    # deepest scanned point at each pixel: a patch there goes behind it, so it fills only what nothing covers
    behind = np.full((Hp, Wp), np.inf)
    np.minimum.at(behind, (av[oka], au[oka]), ((Xa - P['origin']) @ P['n'])[oka])
    behind = -ndimage.grey_dilation(np.where(np.isfinite(behind), -behind, -np.inf), size=3)
    img = np.where(cnt[..., None] > 0, acc / np.maximum(cnt, 1)[..., None], np.nan)
    # surface pixels with no colour sample (closing) take their neighbours' colour
    gaps = cov_all & np.isnan(img[..., 0])
    if gaps.any():
        _, (iy, ix) = ndimage.distance_transform_edt(np.isnan(img[..., 0]), return_indices=True)
        img[gaps] = img[iy[gaps], ix[gaps]]
    img = np.nan_to_num(img)
    # what belongs to a piece (hidden with it) is not this surface once the piece moves
    pc = np.full((Hp, Wp), -1); pc[pv, pu] = piece_of[rep]
    # surface coloured from a photo where a piece stood in front: the piece's ghost, it goes with that piece
    gh = ghost_of[rep]; sel = gh >= 0
    pc[pv[sel], pu[sel]] = gh[sel]
    # things standing just in front (furniture that stays): its gaps are hidden anyway
    fr = (d > FRONT[0]) & (d < FRONT[1]) & ~is_fill
    Xf, _, repf = sample_tris(fr, spacing=0.03)
    fu = ((Xf - P['origin']) @ P['u'] / PX).astype(int); fv = ((Xf - P['origin']) @ P['v'] / PX).astype(int)
    okf = (fu >= 0) & (fu < Wp) & (fv >= 0) & (fv < Hp)
    front = np.zeros((Hp, Wp), bool); front[fv[okf], fu[okf]] = True
    front = ndimage.binary_dilation(front, iterations=3)
    front_staying = np.zeros((Hp, Wp), bool); st = okf & (piece_of[repf] < 0)
    front_staying[fv[st], fu[st]] = True; front_staying = ndimage.binary_dilation(front_staying, iterations=3)
    front_piece = np.zeros((Hp, Wp), bool); fp = okf & (piece_of[repf] >= 0)
    front_piece[fv[fp], fu[fp]] = True; front_piece = ndimage.binary_dilation(front_piece, iterations=3)
    # the surface out of the pieces' shadow: scanned, not a piece's, not right behind one
    lit = cov_all & (pc < 0) & ~ndimage.binary_dilation(front_piece, iterations=15)

    # 1) holes already there
    holes = inside & ~cov_all
    # the photographer's feet: laid anew on top of the scan there, and nothing is copied from it
    feet = np.zeros((Hp, Wp), bool)
    if P['kind'] == 'floor':
        ft = feet_photos(P, on, X[okp], col, rep)[rep]
        if ft.any():
            feet[pv[ft], pu[ft]] = True
            feet = ndimage.binary_dilation(ndimage.binary_closing(feet, iterations=4), iterations=3) & inside
            # (every bump of the scan there lies under the patch)
            top = np.full((Hp, Wp), -np.inf); np.maximum.at(top, (pv, pu), ((X[okp] - P['origin']) @ P['n']))
            top = ndimage.grey_dilation(top, size=5)
            feet_depth = np.where(np.isfinite(top), top, surface_depth(depth_known, feet)) + LIFT
            cov_all = cov_all & ~feet; lit = lit & ~feet
    S_floor = cov_all & (pc < 0) & inside
    CLEAN = clean_floor(img, S_floor, strict=P['kind'] == 'floor')   # the plain surface, once per plane: every fill copies only from here
    L = lattice(img, S_floor) if P['kind'] == 'floor' else None
    # what the AI fill (LaMa) may redo: walls and ceiling always, the floor only when the rules have little to copy
    plane_src[P['kind']] = [img, cov_all & (pc < 0), P['kind'] != 'floor']
    if os.environ.get('PATCH_DEBUG'): plane_dbg[P['kind']] = {'cov': cov_all.copy(), 'inside': inside.copy(), 'img': img.copy(), 'pc': pc.copy()}
    if os.environ.get('PATCH_DEBUG') and P['kind'] == 'floor': floor_dbg = {'img': img.copy(), 'clean': CLEAN.copy(), 'cov': cov_all.copy(), 'pc': pc.copy()}
    if L is not None: print('floor repeat', np.round(L[0], 1), None if L[1] is None else np.round(L[1], 1), round(L[2], 2), flush=True)
    lab, nl = ndimage.label(holes)
    border = ~ndimage.binary_erosion(inside, iterations=1, border_value=0)
    for k in range(1, nl + 1):
        R = lab == k
        a_m2 = R.sum() * PX * PX
        touches = (R & border).any()
        if a_m2 < 0.0004: continue
        # with no grey shell behind the room any more, every gap on a known surface is filled, whatever its size;
        # only a doorway is left open
        if P['kind'].startswith('wall'):
            ys, xs = np.where(R)
            wd, ht = np.ptp(xs) * PX, (ys.max() + 1) * PX
            if ys.min() * PX < 0.1 and DOOR[0] <= wd <= DOOR[1] and ht >= DOOR[2] and R.sum() > 0.6 * (np.ptp(xs) + 1) * (ys.max() + 1): continue
        Pts = P3[R]
        # (photos are only looked up where they can be used)
        # nor behind a piece: every photo there shows the gap in the piece's shadow
        # (only with plain wall close by to take the colour from: a gap deep behind a wardrobe on a dark wall keeps
        # the usual fill, else it comes out as a light square on the dark wall)
        lit_near = lit & ndimage.binary_dilation(R, iterations=25) if P['kind'] != 'floor' else None
        by_piece = P['kind'] != 'floor' and (ndimage.binary_dilation(R, iterations=10) & front_piece).any() and lit_near.sum() > 300
        use_photos = not (a_m2 > BIG_HOLE or P['kind'] == 'floor' or by_piece)
        pc_col = photo_colours(Pts, P['n'], bare=False) if use_photos else np.full((len(Pts), 3), np.nan, np.float32)
        # a big gap is a part of the room no photo looked at squarely (glare, grazing views): photos there read as
        # bright smears, so it takes the surface's own light and grain instead
        # the floor too: shiny tiles throw back the window in every photo; its own pattern carried in reads truer
        if a_m2 > BIG_HOLE or P['kind'] == 'floor': pc_col[:] = np.nan
        seen = ~np.isnan(pc_col[:, 0])
        hidden = (R & front_staying).sum() / R.sum()
        seen = trust_photo(pc_col, img, cov_all, R)
        # (the floor gets one fill for all its patches, further down)
        if P['kind'] == 'floor': fill = img
        elif by_piece: fill = coarse_fill(img, lit_near, R)
        else: fill = carry_in(img, cov_all, R) if a_m2 <= BIG_HOLE else coarse_fill(img, cov_all, R)
        if P['kind'] != 'floor':
            pf = photo_fill(pc_col, seen, img, cov_all, R); seen = no_glare(pf, seen, img, cov_all, R)
            fill[R] = np.where(seen[:, None], pf, fill[R])
            # (behind a piece the scan round the gap is in its shadow and goes with it: matched to the plain wall only)
            fill = seam_match(fill, img, lit_near if by_piece else cov_all, R)
        patches.append({'name': f"hole__{P['kind']}__{k}", 'plane': P, 'R': R, 'img': fill, 'cov': cov_all & (pc < 0), 'seen': float(seen.mean()), 'scan': cov_all & (pc < 0), 'depth': np.where(np.isfinite(behind), np.minimum(surface_depth(depth_known, R), behind - 0.004), surface_depth(depth_known, R))})
    if feet.any():
        print('floor: feet of the person scanning', round(float(feet.sum() * PX * PX), 2), 'm2 laid anew', flush=True)
        patches.append({'name': 'hole__floor__feet', 'plane': P, 'R': feet, 'img': img, 'cov': cov_all & (pc < 0), 'seen': 0.0, 'scan': cov_all & (pc < 0), 'depth': feet_depth})
    # 2) the spot each piece leaves
    # the scan just around this surface (bumps and shards off it included), for what goes with each spot
    band_t = (best_plane == pi) & ~is_fill & (piece_of < 0)
    lay = None
    if P['kind'] == 'floor':
        # what lies on the floor a little above it (a sheet, clothes): not the floor, it goes with the piece it spreads from
        lay_t = (np.abs(nrm @ P['n']) > 0.5) & (d >= ON_PLANE * 0.5) & (d < 0.3) & ~is_fill & (piece_of < 0)
        band_t = band_t | lay_t
        Xl, _, _ = sample_tris(lay_t, spacing=0.01)
        lu = ((Xl - P['origin']) @ P['u'] / PX).astype(int); lv = ((Xl - P['origin']) @ P['v'] / PX).astype(int)
        okl = (lu >= 0) & (lu < Wp) & (lv >= 0) & (lv < Hp)
        lay = np.zeros((Hp, Wp), bool); lay[lv[okl], lu[okl]] = True
        lay = ndimage.binary_opening(ndimage.binary_closing(lay, iterations=2), iterations=1)
    Xb, _, repb = sample_tris(band_t, spacing=0.01)
    bu = ((Xb - P['origin']) @ P['u'] / PX).astype(int); bv = ((Xb - P['origin']) @ P['v'] / PX).astype(int)
    okb = (bu >= 0) & (bu < Wp) & (bv >= 0) & (bv < Hp)
    bu, bv, repb = bu[okb], bv[okb], repb[okb]
    nb = np.bincount(repb, minlength=len(T))
    # by a wall: every bit of scan close to it, with its own colour (the black gap behind a wardrobe can stand a few
    # centimetres before good wall: in the wall's picture the two are mixed)
    side = None
    if P['kind'].startswith('wall'):
        Xs, cs_, reps = sample_tris(~is_fill & (piece_of < 0) & (ghost_of < 0) & (np.abs(d) < 0.15), spacing=0.01)
        su = ((Xs - P['origin']) @ P['u'] / PX).astype(int); sv = ((Xs - P['origin']) @ P['v'] / PX).astype(int)
        oks = (su >= 0) & (su < Wp) & (sv >= 0) & (sv < Hp) & ~np.isnan(cs_[:, 0])
        su, sv, reps = su[oks], sv[oks], reps[oks]; sY = cs_[oks] @ np.array([0.3, 0.59, 0.11])
        side = np.bincount(reps, minlength=len(T))
    for n, pid in enumerate(piece_ids):
        mine = pc == n
        # where the piece itself stands over this surface (floor: its footprint; wall: what is right in front)
        sel = piece_of == n
        Xp, _, _ = sample_tris(sel, spacing=0.02)
        if not len(Xp): continue
        dd = (Xp - P['origin']) @ P['n']
        near = dd < (3.0 if P['kind'] == 'floor' else 0.4)
        if P['kind'] == 'ceiling': near = dd < 0.15
        Xp = Xp[near]
        if not len(Xp): continue
        qu = ((Xp - P['origin']) @ P['u'] / PX).astype(int); qv = ((Xp - P['origin']) @ P['v'] / PX).astype(int)
        okq = (qu >= 0) & (qu < Wp) & (qv >= 0) & (qv < Hp)
        foot = np.zeros((Hp, Wp), bool); foot[qv[okq], qu[okq]] = True
        foot = ndimage.binary_closing(foot, iterations=3) | foot
        foot = ndimage.binary_fill_holes(foot)
        others = cov_all & (pc != n)
        R = inside & (foot | mine) & ~(others & ~mine)
        R = ndimage.binary_opening(R, iterations=1)
        if R.sum() * PX * PX < 0.01: continue
        _st = [P['kind'], pid, round(foot.sum()*1e-4,2), round((mine&~foot).sum()*1e-4,2), round(R.sum()*1e-4,2)]
        # The real scan is replaced only where it really is the piece or its shadow: its footprint, its colour cast
        # (photo ghosts) close to it, its contact marks just round it, and what lies on the floor joined to it. Plain
        # floor or wall further out stays exactly as scanned (it was all repainted before: the tiles were lost).
        near_foot = ndimage.binary_dilation(foot, iterations=SPOT_REACH)
        R = R & (foot | near_foot)
        R = inside & marks_around(img, cov_all, R, pc, CLEAN if P['kind'] == 'floor' else None, reach=SPOT_REACH)
        if P['kind'].startswith('wall'): R = inside & with_crevice(img, cov_all, R)
        _st.append(round(R.sum()*1e-4,2))
        if lay is not None and lay.any():
            # a sheet or clothes spread from the piece: the lying thing itself (and a 2 px rim), no more
            lab, _ = ndimage.label(lay)
            touch = np.unique(lab[ndimage.binary_dilation(R, iterations=3)]); touch = touch[touch > 0]
            R = inside & (R | ndimage.binary_dilation(np.isin(lab, touch), iterations=2))
        # the scanned triangles mostly under the spot (its shadow, its colour smeared on, bumps of the wall poking
        # through) go with the piece: hidden once it moves, the patch grown to cover them whole
        _st.append(round(R.sum()*1e-4,2))
        inR = np.bincount(repb, weights=R[bv, bu], minlength=len(T))
        take = (nb > 0) & (inR >= 0.8 * nb)
        if take.any():
            tk = take[repb]
            R[bv[tk], bu[tk]] = True
            ghost_extra.setdefault(n, set()).update(np.where(take)[0].tolist())
        if side is not None:
            rl_ = rim_light(img, cov_all, R)
            if rl_ is not None:
                by = ndimage.binary_dilation(R, iterations=CREVICE // 2)
                black = (side > 0) & (np.bincount(reps, weights=by[sv, su] & (sY < CREVICE_DARK * rl_[0][sv, su]), minlength=len(T)) >= 0.6 * side)
                if black.any():
                    tk = black[reps]; add = np.zeros_like(R); add[sv[tk], su[tk]] = True
                    R = R | (ndimage.binary_dilation(add, iterations=1) & inside)
                    ghost_extra.setdefault(n, set()).update(np.where(black)[0].tolist())
        # whatever hides with this piece and has no other scanned surface at its place is patched too, however thin or
        # far from the footprint: else its spot is a see-through slit once the piece moves
        hides = piece_of == n
        if n in ghost_extra: hides[list(ghost_extra[n])] = True
        hr = hides[rep]
        gone = np.zeros((Hp, Wp), bool); gone[pv[hr], pu[hr]] = True
        stays = np.zeros((Hp, Wp), bool); stays[pv[~hr], pu[~hr]] = True
        gone = ndimage.binary_closing(gone, iterations=1) & inside & ~stays
        if gone.any(): R = R | (ndimage.binary_dilation(gone, iterations=1) & inside)
        _st.append(round(R.sum()*1e-4,2)); _st.append(round((R & cov_all).sum()*1e-4,2))
        if os.environ.get('PATCH_STATS'): print('STAT', *_st, flush=True)
        surf = cov_all & ~R & (pc < 0)  # the surface left once the piece is gone
        Pts = P3[R]
        # a photo counts only if it saw the spot past the piece (the piece in the depth test): otherwise it shows the piece
        # no photos here: every photo of the spot shows it in the piece's shadow (the light of the day of the scan),
        # so the plain surface around is carried in instead
        pc_col = np.full((len(Pts), 3), np.nan, np.float32)
        seen = trust_photo(pc_col, img, surf, R)
        if P['kind'] == 'floor': fill = img; seen[:] = False
        else:
            # the wall left behind a piece: copied only from its plain parts (not the piece's colour smeared onto it)
            cs = lit & surf & ndimage.binary_dilation(R, iterations=25)
            if cs.sum() < 300: cs = CLEAN & surf
            # smooth colour of the plain wall all round with its grain: a copy of a nearby part would bring that
            # part's marks along (a dark stain, the next piece's shadow)
            fill = wall_fill(img, surf & ~ndimage.binary_dilation(front_piece & ~R, iterations=2), R, CLEAN & surf)
            if fill is None: fill = coarse_fill(img, cs, R)
        if P['kind'] != 'floor':
            pf = photo_fill(pc_col, seen, img, surf, R); seen = no_glare(pf, seen, img, surf, R)
            fill[R] = np.where(seen[:, None], pf, fill[R])
            fill = seam_match(fill, img, surf, R)
        spot_depth = surface_depth(np.where(surf, depth_known, np.nan), R) + LIFT
        if P['kind'] != 'floor':
            # never out in front of the wall the scan shows behind the spot (the ring round a spot by a wardrobe can
            # be the wardrobe's own side: the patch would float in the room)
            spot_depth = np.where(np.isfinite(behind), np.minimum(spot_depth, behind + LIFT), spot_depth)
        patches.append({'name': f"piece__{pid}__{P['kind']}", 'plane': P, 'R': R, 'img': fill, 'cov': surf, 'seen': float(seen.mean()), 'scan': cov_all & (pc < 0), 'depth': spot_depth})
    if P['kind'].startswith('wall'): wall_scraps(P, img, cov_all, d, depth_known)
    if P['kind'] == 'floor': floor_scraps(P, pi, img, cov_all, CLEAN, depth_known, bu, bv, repb, nb)
    if P['kind'] == 'floor':
        # one fill for the whole floor: the gaps and the spots overlap (all show once every piece is moved), and
        # different fills over each other flicker as a patchwork; drawn once, they agree wherever they overlap
        mine_p = [p for p in patches if p['plane'] is P]
        if mine_p:
            U = np.zeros_like(mine_p[0]['R'])
            for p in mine_p: U |= p['R']
            # source: the plain floor, not as strict as CLEAN (light falls off across a room: the strict one keeps
            # only the brightest middle, too little to copy whole tiles or planks from); light brought to the spot
            SQ = clean_floor(img, S_floor & ~U)
            base = smooth_fill(img, SQ, U, blur=20)
            q = lattice_quilt_aligned(img, SQ, U, L, base=base) if (L is not None and L[2] >= 0.25) else None
            # copied planks or tiles, or LaMa over them? LaMa gives the more even floor when it has a fair share of plain
            # floor to go by (47% of the patched area: d9ea), but with next to none (8%: 0938) it paints green and grey
            # stains, so there the copies stay. FLOOR_AI=0 always keeps the copies, FLOOR_AI=1 always asks LaMa
            ask = os.environ.get('FLOOR_AI', 'auto')
            enough = ask == '1' or (ask != '0' and SQ.sum() >= 0.25 * U.sum())
            plane_src[P['kind']][2] = q is None or (SQ.sum() < U.sum() and enough)
            print('floor: lattice', L is not None and L[2] >= 0.25, 'plain floor', int(SQ.sum()), 'patched', int(U.sum()), '-> AI fill', plane_src[P['kind']][2], flush=True)
            if q is None: q = quilt_fill(img, CLEAN & ~U, U)
            if q is not None:
                fillU, todo = q
                if todo.any(): fillU[todo] = carry_in(img, CLEAN & ~U, todo)[todo]
            else: fillU = floor_fill(img, CLEAN & ~U, U, L)
            fillU = seam_match(fillU, img, CLEAN & ~U, U)
            for p in mine_p: p['img'] = fillU
    # what the backing sheet needs (made after the AI fill): the deepest scanned point per pixel, also where the scan
    # goes far behind this surface (a window recess, a view through a door): the sheet goes back behind that too
    deep_t = (d < -0.30) & (d > -4.0) & ~is_fill
    Xd, _, _ = sample_tris(deep_t, spacing=0.03)
    ku = ((Xd - P['origin']) @ P['u'] / PX).astype(int); kv = ((Xd - P['origin']) @ P['v'] / PX).astype(int)
    okd = (ku >= 0) & (ku < Wp) & (kv >= 0) & (kv < Hp)
    deep = np.zeros((Hp, Wp)); np.minimum.at(deep, (kv[okd], ku[okd]), ((Xd - P['origin']) @ P['n'])[okd])
    deep = ndimage.grey_erosion(deep, size=9)
    open_ = holes.copy()
    for p in patches:
        if p['plane'] is P: open_ &= ~p['R']        # (a gap left open on purpose: a doorway)
    backing[P['kind']] = {'P': P, 'behind': behind, 'inside': inside, 'deep': deep, 'no': ndimage.binary_opening(open_, iterations=5)}
    # 3) shadows that were there in only a few photos (the person scanning)
    if os.environ.get('RELIGHT', '0') in ('1', P['kind']):
        # (not right by a piece: photos from aside catch the piece's own colour there)
        rl = relight(P, img, cov_all & lit, pc, depth_known, P3)
        if rl is not None:
            patches.append({'name': f"hole__{P['kind']}__relit", 'plane': P, 'R': rl['R'], 'img': rl['img'], 'cov': cov_all & (pc < 0), 'seen': 1.0, 'scan': cov_all & (pc < 0), 'depth': rl['depth']})
    print(P['kind'], 'done', len(patches), 'patches so far', round(time.time() - t0, 1), 's', flush=True)
    # what hides with each piece here, for the walls standing inside the room (they need no colours)
    if MINE is not None: note(f'part_ghosts_{pi}', {n: st - ghosts_before.get(n, set()) for n, st in ghost_extra.items()})
for pi, kid in kids.items():
    for n, st in (noted(f'part_ghosts_{pi}', kid) or {}).items(): ghost_extra.setdefault(n, set()).update(st)

# ---- walls standing inside the outline (a bathroom's corner, a partition): no surface of the room's plan, so their
# holes would show the far wall and floor behind them. Each is found from the scan itself and only its gaps are filled:
# narrow ones, with the same wall on both sides, where the scan has nothing just behind (a door's recess).
STAND_M2 = 0.5
STAND_GAP = 45       # pixels between the two sides
STAND_HOLE_M2 = 0.35
STAND_CREASE = 150   # pixels
STAND_SIDE = 0.35    # share of the edge of what a piece took that is this wall
STAND_RIM = 0.75     # share of a gap's edge that is this wall (an opening's edge, a window frame, has less)
def standing_walls():
    free = (best_plane < 0) & (piece_of < 0) & ~is_fill & (ghost_of < 0) & (np.abs(nrm[:, 1]) < 0.3)
    eye = np.mean([c['pos'] for c in cams], axis=0)
    for k in range(4):
        g = np.where(free)[0]
        if area[g].sum() < STAND_M2: return
        ang = np.arctan2(nrm[g, 2], nrm[g, 0]) % np.pi
        best = (0, None)
        for a in np.radians(np.arange(0, 180, 3)):
            m = np.abs(np.sin(ang - a)) < 0.12
            if not m.any(): continue
            o = ctr[g[m], 0] * np.cos(a) + ctr[g[m], 2] * np.sin(a)
            h, ed = np.histogram(o, bins=np.arange(o.min() - 0.04, o.max() + 0.12, 0.04), weights=area[g[m]])
            j = int(h.argmax())
            if h[j] > best[0]: best = (h[j], (a, ed[j] + 0.02))
        if best[1] is None or best[0] < STAND_M2 / 2: return
        a, o = best[1]
        for _ in range(3):      # (fitted to its own points)
            n = np.array([np.cos(a), 0, np.sin(a)])
            m = g[(np.abs(ctr[g] @ n - o) < 0.06) & (np.abs(nrm[g] @ n) > 0.9)]
            if len(m) < 50: break
            q = ctr[m][:, [0, 2]]; c0 = np.average(q, axis=0, weights=area[m])
            _, _, vt = np.linalg.svd((q - c0) * np.sqrt(area[m])[:, None], full_matrices=False)
            a = np.arctan2(vt[1, 1], vt[1, 0]); o = float(c0 @ vt[1])
        n = np.array([np.cos(a), 0, np.sin(a)])
        m = g[(np.abs(ctr[g] @ n - o) < 0.06) & (np.abs(nrm[g] @ n) > 0.9)]
        free[g[np.abs(ctr[g] @ n - o) < 0.08]] = False
        if area[m].sum() < STAND_M2: continue
        # (it faces the photos its colours came from: the middle of the room can lie behind a partition)
        side = 0.0
        for ci in np.unique(TC[m]):
            c = cam_of.get(kfs[ci]['textureFile'])
            if c is not None: side += area[m[TC[m] == ci]].sum() * np.sign(np.asarray(c['pos']) @ n - o)
        if side < 0 or (side == 0 and eye @ n < o): n, o = -n, -o
        u = np.array([-n[2], 0, n[0]]); al = ctr[m] @ u
        lo, hi = al.min() - 0.05, al.max() + 0.05
        P = {'kind': f'stand{k}', 'origin': n * o + u * lo + np.array([0, floor_y, 0]), 'u': u, 'v': np.array([0, 1, 0.]), 'n': n,
             'size': np.array([hi - lo, ceil_y - floor_y])}
        Wp, Hp = (P['size'] / PX).astype(int) + 1
        dist = (ctr - P['origin']) @ n
        stay = (piece_of < 0) & ~is_fill & (ghost_of < 0)
        def raster(sel):
            X, col, _ = sample_tris(sel, spacing=0.004)      # (dense: a sliver 1 cm wide is a gap too)
            pu = ((X - P['origin']) @ u / PX).astype(int); pv = ((X - P['origin']) @ P['v'] / PX).astype(int)
            ok = (pu >= 0) & (pu < Wp) & (pv >= 0) & (pv < Hp)
            return X[ok], col[ok], pu[ok], pv[ok]
        X, col, pu, pv = raster(stay & (np.abs(dist) < ON_PLANE) & (np.abs(nrm @ n) > 0.8))
        cov = np.zeros((Hp, Wp), bool); cov[pv, pu] = True
        cnt = np.zeros((Hp, Wp)); acc = np.zeros((Hp, Wp, 3)); dep = np.zeros((Hp, Wp)); dn = np.zeros((Hp, Wp))
        good = ~np.isnan(col[:, 0]); np.add.at(acc, (pv[good], pu[good]), col[good]); np.add.at(cnt, (pv[good], pu[good]), 1)
        np.add.at(dep, (pv, pu), (X - P['origin']) @ n); np.add.at(dn, (pv, pu), 1)
        if (cnt > 0).sum() < 1000: continue
        _, (iy, ix) = ndimage.distance_transform_edt(cnt == 0, return_indices=True)
        img = (acc / np.maximum(cnt, 1)[..., None])[iy, ix]
        _, _, bu, bv = raster(stay & (dist > -0.35) & (dist < 0.1))
        near = np.zeros((Hp, Wp), bool); near[bv, bu] = True
        # (a small bit just behind is a crease of the wall itself, not a recess)
        lab, _ = ndimage.label(near & ~cov); near &= cov | (np.bincount(lab.ravel())[lab] >= STAND_CREASE)
        def between(c):     # how wide the gap is at each pixel along a row
            x = np.arange(c.shape[1])[None]
            l = np.maximum.accumulate(np.where(c, x, -10 ** 6), axis=1)
            r = np.minimum.accumulate(np.where(c, x, 10 ** 6)[:, ::-1], axis=1)[:, ::-1]
            return r - l
        holes = ~near & ((between(cov) <= STAND_GAP) | (between(cov.T).T <= STAND_GAP))
        # the slivers the app's clean-up takes out of the wall itself, thinner than a pixel
        _, _, fu, fv = raster(is_fill & (np.abs(dist) < ON_PLANE) & (np.abs(nrm @ n) > 0.8))
        cut = np.zeros((Hp, Wp), bool); cut[fv, fu] = True
        holes |= cut
        def filled(R):
            # the wall's colour carried straight across from the hole's rim (smoothed along it), with its grain
            wy, wx = window(R, 12)
            Rw, cw = R[wy, wx], (cov & ~R)[wy, wx]
            wt = ndimage.gaussian_filter(cw.astype(float), 3)
            rim = np.stack([ndimage.gaussian_filter(img[wy, wx, c] * cw, 3) for c in range(3)], -1) / np.maximum(wt, 1e-6)[..., None]
            known = np.where((cw & ndimage.binary_dilation(Rw, iterations=2))[..., None], rim, np.nan)
            todo = Rw | (ndimage.binary_dilation(Rw, iterations=2) & ~cw)
            if not np.isfinite(known).any(): return None, None
            fill = img.copy(); fill[wy, wx] = np.where(Rw[..., None], harmonic(todo, known), img[wy, wx])
            fill = np.where(R[..., None], np.clip(fill + grain(img, cov, R), 0, 1), fill)
            return fill, surface_depth(np.where(dn > 0, dep / np.maximum(dn, 1), np.nan), R) - 0.004
        lab, nl = ndimage.label(holes); done = 0
        for j in range(1, nl + 1):
            R = lab == j; m2 = R.sum() * PX * PX
            if (m2 < 0.0002 and not (cut & R).any()) or m2 > STAND_HOLE_M2: continue
            if cov[ndimage.binary_dilation(R, iterations=2) & ~R].mean() < STAND_RIM: continue
            R = ndimage.binary_dilation(R, iterations=1)
            fill, depth = filled(R)
            if fill is None: continue
            patches.append({'name': f"hole__{P['kind']}__{j}", 'plane': P, 'R': R, 'img': fill, 'cov': cov, 'seen': 0.0, 'scan': cov, 'depth': depth}); done += 1
        # what a piece's cut took out of this wall (the strip it stood against): patched once the piece moves
        for i, pid in enumerate(piece_ids):
            mine = piece_of == i
            if i in ghost_extra: mine[list(ghost_extra[i])] = True
            _, _, qu, qv = raster(mine & ~is_fill & (np.abs(dist) < ON_PLANE) & (np.abs(nrm @ n) > 0.8))
            R = np.zeros((Hp, Wp), bool); R[qv, qu] = True
            R = ndimage.binary_closing(R, iterations=2) & ~cov
            lab, nl = ndimage.label(R); size = np.bincount(lab.ravel())
            for j in range(1, nl + 1):     # (only where the wall itself goes on round it, not a piece's own flat side)
                b = lab == j
                if size[j] < 5 or cov[ndimage.binary_dilation(b, iterations=3) & ~b].mean() < STAND_SIDE: R &= ~b
            if R.sum() * PX * PX < 0.0005: continue
            R = ndimage.binary_dilation(R, iterations=1)
            fill, depth = filled(R)
            if fill is None: continue
            patches.append({'name': f"piece__{pid}__{P['kind']}", 'plane': P, 'R': R, 'img': fill, 'cov': cov, 'seen': 0.0, 'scan': cov, 'depth': depth})
            print('  ', pid, 'took', round(float(R.sum() * PX * PX), 3), 'm2 of it', flush=True)
        print('standing wall', k, np.round(area[m].sum(), 2), 'm2', done, 'gaps filled', flush=True)
try:
    np.random.seed(99)
    if MINE is None: standing_walls()
except Exception as exc: print('standing walls failed, left as they are:', str(exc)[-300:], flush=True)  # noqa: BLE001

# ---- GLB: one mesh per patch, cells of CELL px, textured with the patch's crop ----
def glb_write(path, items, extras=None):
    bufs, views, acc, meshes, nodes, mats, imgs, texs = [], [], [], [], [], [], [], []
    off = 0
    def view(b):
        nonlocal off
        b += b'\0' * (-len(b) % 4)
        bufs.append(b); views.append({'buffer': 0, 'byteOffset': off, 'byteLength': len(b)}); off += len(b)
        return len(views) - 1
    for it in items:
        pos = it['pos'].astype(np.float32); uv = it['uv'].astype(np.float32); idx = it['idx'].astype(np.uint32).ravel()
        acc.append({'bufferView': view(pos.tobytes()), 'componentType': 5126, 'count': len(pos), 'type': 'VEC3', 'min': pos.min(0).tolist(), 'max': pos.max(0).tolist()})
        acc.append({'bufferView': view(uv.tobytes()), 'componentType': 5126, 'count': len(uv), 'type': 'VEC2'})
        acc.append({'bufferView': view(idx.tobytes()), 'componentType': 5125, 'count': len(idx), 'type': 'SCALAR'})
        imgs.append({'bufferView': view(it['jpeg']), 'mimeType': 'image/jpeg'}); texs.append({'source': len(imgs) - 1, 'sampler': 0})
        mats.append({'pbrMetallicRoughness': {'baseColorTexture': {'index': len(texs) - 1}, 'metallicFactor': 0, 'roughnessFactor': 1}, 'doubleSided': True})
        meshes.append({'primitives': [{'attributes': {'POSITION': len(acc) - 3, 'TEXCOORD_0': len(acc) - 2}, 'indices': len(acc) - 1, 'material': len(mats) - 1}]})
        nodes.append({'mesh': len(meshes) - 1, 'name': it['name']})
    blob = b''.join(bufs)
    gl = {'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': list(range(len(nodes))), **({'extras': extras} if extras else {})}], 'nodes': nodes, 'meshes': meshes,
          'materials': mats, 'images': imgs, 'textures': texs, 'samplers': [{'magFilter': 9729, 'minFilter': 9729, 'wrapS': 33071, 'wrapT': 33071}],
          'buffers': [{'byteLength': len(blob)}], 'bufferViews': views, 'accessors': acc}
    js = json.dumps(gl).encode(); js += b' ' * (-len(js) % 4)
    path.write_bytes(struct.pack('<III', 0x46546C67, 2, 28 + len(js) + len(blob)) + struct.pack('<II', len(js), 0x4E4F534A) + js + struct.pack('<II', len(blob), 0x004E4942) + blob)

items, listing = [], []
# AI fill (LaMa): each chosen surface goes out as an image, its patched part and what was never scanned (or lies
# under a piece) as the mask; the filled image comes back into the patched pixels only (the scan stays as it is).
#   LAMA_APP=<modal app>  in the cloud: the app's lama_fill GPU function; if it fails, the rule fill stays
#   LAMA_EXPORT=<dir> / LAMA_IMPORT=<dir>  laptop tests (dir/<surface>.png, _hole.png out; _filled.png in)
# A straight edge on a wall (a curtain's side) that runs into a spot from above: the AI fill loses it there and blends the
# curtain into the wall. A strip of both sides of it is carried on down first, for the fill to follow.
EDGE_STEP = 0.2; EDGE_LONG = 40; EDGE_SIDE = 6    # light; px of it seen above the spot; px each side
EDGE_WIDE = 30     # px on both sides that keep the two lights (a fold of the curtain, a strip by a corner do not)
def edge_guides(kind, img, mask):
    Y = ndimage.gaussian_filter(np.nan_to_num(img) @ np.array([0.3, 0.59, 0.11]), (3, 1))
    H, W = mask.shape; g = EDGE_SIDE; img, out, done = img.copy(), mask.copy(), []
    step = np.zeros((H, W)); step[:, g:-g] = Y[:, 2 * g:] - Y[:, :-2 * g]
    ok = ~mask & ~np.roll(mask, g, 1) & ~np.roll(mask, -g, 1)
    strong = ok & (np.abs(step) > EDGE_STEP)
    score = []
    for x in range(2 * g, W - 2 * g):
        col = mask[:, x - g:x + g + 1].any(1)
        # the gap going down from the edge: its top, and the length of wall seen above it
        low = np.where(col[: int(0.6 * H)])[0]
        if not len(low): continue
        v = low[0]
        while v < H and col[v]: v += 1
        if v - low[0] < 20 or v + EDGE_LONG >= H: continue
        s = step[v:v + EDGE_LONG, x] * strong[v:v + EDGE_LONG, x]
        if (np.sign(s) == np.sign(np.median(s))).mean() < 0.85 or np.median(s) == 0: continue
        if x < EDGE_WIDE or x + EDGE_WIDE >= W: continue
        far = [(Y[v:v + EDGE_LONG, a:b], ~mask[v:v + EDGE_LONG, a:b]) for a, b in ((x - EDGE_WIDE, x - EDGE_WIDE // 2), (x + EDGE_WIDE // 2, x + EDGE_WIDE))]
        if any(m.mean() < 0.5 for _, m in far): continue
        wide = np.median(far[1][0][far[1][1]]) - np.median(far[0][0][far[0][1]])
        if wide * np.median(s) <= 0 or abs(wide) < EDGE_STEP: continue
        score.append((abs(np.median(s)), x, low[0], v))
    for a, x, v0, v in sorted(score, reverse=True):
        if any(abs(x - q) < 4 * g for q in done): continue
        done.append(x)
        strip = np.median(img[v:v + 15, x - g:x + g + 1], axis=0)
        rows = mask[v0:v, x - g:x + g + 1]
        img[v0:v, x - g:x + g + 1] = np.where(rows[..., None], strip[None], img[v0:v, x - g:x + g + 1])
        out[v0:v, x - g:x + g + 1] = False
        print('edge carried down', kind, 'at', x, 'from', v, 'to', v0, 'step', round(float(a), 2), flush=True)
    return img, out

def lama_items():
    from PIL import Image
    import io
    items = []
    for kind, (img_k, real, use) in plane_src.items():
        U = np.zeros(real.shape, bool)
        for p in patches:
            if p['plane']['kind'] == kind: U |= p['R']
        if not use or not U.any(): continue
        mask = U | ~real
        if kind.startswith('wall'): img_k, mask = edge_guides(kind, img_k, mask)
        for px, c in dark_wall.get(kind, []):
            img_k = np.where(px[..., None], c, img_k); mask = mask & ~px
        enc = lambda a: (lambda b: (Image.fromarray(a).save(b, 'PNG'), b.getvalue())[1])(io.BytesIO())
        items.append((kind, enc((np.clip(np.where(mask[..., None], 0.5, img_k), 0, 1) * 255).astype(np.uint8)), enc((mask * 255).astype(np.uint8))))
    return items


floor_mix = {}
FLOOR_MIX_SIGMA = 6     # px (cm): finer than this comes from the copied planks / tiles, coarser from LaMa
FLOOR_MIX_DETAIL = 1.0


def lama_take(kind, png):
    from PIL import Image
    import io
    f = np.asarray(Image.open(io.BytesIO(png)).convert('RGB')).astype(np.float32) / 255
    for p in patches:
        if p['plane']['kind'] == kind:
            R = p['R']; f2 = f[:R.shape[0], :R.shape[1]]
            if f2.shape[:2] != R.shape: continue
            if kind == 'floor':
                # the floor: LaMa's colour and light, the real planks or tiles the rules copied laid on top (LaMa
                # alone smooths them away)
                key = id(p['img'])
                if key not in floor_mix:
                    rule = p['img']
                    # blurred within the floor only (what lies off it, unscanned or under a piece, would darken the edge)
                    D = np.zeros(R.shape, bool)
                    for q in patches:
                        if q['plane']['kind'] == kind: D |= q['R']
                    D |= plane_src[kind][1]
                    wD = ndimage.gaussian_filter(D.astype(np.float32), FLOOR_MIX_SIGMA) + 1e-6
                    low = lambda a: np.stack([ndimage.gaussian_filter(a[..., c] * D, FLOOR_MIX_SIGMA) for c in range(3)], -1) / wD[..., None]
                    # the copied grain as light only (in the floor's hue, LaMa's): copied patches of another hue (a
                    # bluish shadow, a rug's edge) would show as blotches
                    Y = np.array([0.299, 0.587, 0.114], np.float32)
                    ratio = np.clip((rule @ Y + 0.02) / (low(rule) @ Y + 0.02), 0.6, 1.5)
                    floor_mix[key] = np.clip(low(f2) * (1 + (ratio[..., None] - 1) * FLOOR_MIX_DETAIL), 0, 1).astype(np.float32)
                f2 = floor_mix[key]
            # (the neighbours' patches too: this one's rim runs on over them, and would show there in the old fill)
            U = np.zeros(R.shape, bool)
            for q in patches:
                if q['plane'] is p['plane']: U |= q['R']
            p['img'] = p['img'].copy(); p['img'][U] = f2[U]


t_lama = time.time(); asked = None
print('LAMA app', os.environ.get('LAMA_APP'), [k for k, v in plane_src.items() if v[2]], flush=True)
if os.environ.get('LAMA_EXPORT'):
    lam = Path(os.environ['LAMA_EXPORT']); lam.mkdir(parents=True, exist_ok=True)
    its = lama_items()
    for kind, ib, mb in its:
        (lam / f'{kind}.png').write_bytes(ib); (lam / f'{kind}_hole.png').write_bytes(mb)
    (lam / 'planes.json').write_text(json.dumps([{'name': k} for k, _, _ in its]))
elif os.environ.get('LAMA_IMPORT'):
    lam = Path(os.environ['LAMA_IMPORT'])
    for kind, _, _ in lama_items():
        if (lam / f'{kind}_filled.png').exists(): lama_take(kind, (lam / f'{kind}_filled.png').read_bytes())
elif os.environ.get('LAMA_APP') and plane_src:
    its = lama_items()
    def ask(got={}):
        try:
            import modal
            got['filled'] = modal.Function.from_name(os.environ['LAMA_APP'], 'lama_fill').remote(its) if its else ({}, {})
        except Exception as exc:  # noqa: BLE001 - the rule fill stays
            got['error'] = str(exc)[-300:]
        return got
    # (sent off now, put in once it is back: the fine fill's photo work needs none of it and goes on meanwhile)
    from concurrent.futures import ThreadPoolExecutor
    asked = ThreadPoolExecutor(1).submit(ask)
def lama_in():
    global asked
    if asked is None: return
    got = asked.result(); asked = None
    if 'error' in got: print('AI fill failed, rule fill kept:', got['error'], flush=True); return
    filled, meta = got['filled']
    for kind, png in filled.items():
        if kind in plane_src and plane_src[kind][2]: lama_take(kind, png)
    if filled: print('AI fill', sorted(filled), meta, round(time.time() - t_lama, 1), 's', flush=True)

# ---- fine fill: each patched surface again at PX / HI a pixel, the patched part laid with real pieces of that surface
# copied from the photos (planks with their grain, tiles with their grout, plaster), not painted. Steps per surface:
#  1. the surface straight on at 2.5 mm, coloured from as few photos as can cover it (a big area from one photo, the
#     next photo's exposure matched to what is already there): no patchwork of photos, so no triangle facets;
#  2. the clean real surface in it (not what lies on it) cut into squares, flattened of their own light;
#  3. the patched part laid with those squares block by block, each fitting what is already laid beside it, cut
#     along the least visible line (no blending); the same square is not laid next to itself and squares used often
#     give way to others, so no repeat shows;
#  4. the light and colour of the 1 cm fill (rules / LaMa) put back on, so the patch sits in the room's light.
# FINE_FILL=0 turns it off; FINE_DUMP=dir writes each surface's images (for comparison sheets).
HI = 4
FINE = os.environ.get('FINE_FILL', '1') != '0'
cam_sharp = {}
def photo_sharpness(c):
    if c['file'] not in cam_sharp:
        im, _ = photo(c['file'])
        l = im[::4, ::4].astype(np.float32) @ np.array([0.299, 0.587, 0.114], np.float32) / 255
        b = ndimage.gaussian_filter(l, 0.8) - ndimage.gaussian_filter(l, 2.5)
        cam_sharp[c['file']] = float(b.std() / (l.mean() + 0.05))
    return cam_sharp[c['file']]

def hires_box(kind):
    mine = [p for p in patches if p['plane']['kind'] == kind]
    if not mine: return None
    U = np.zeros(mine[0]['R'].shape, bool)
    for p in mine: U |= p['R']
    ys, xs = np.where(ndimage.binary_dilation(U, iterations=40))
    return mine, U, int(ys.min()), int(ys.max()) + 1, int(xs.min()), int(xs.max()) + 1

def cam_view(c, P3, n):
    """Where each point lands in photo c (u, v in its own pixels) and how well c sees it (0: not at all)."""
    X = P3 @ c['w2c'][:3, :3].T + c['w2c'][:3, 3]
    d = X[:, 2]; fx, fy, cx, cy = c['K']
    u = fx * X[:, 0] / np.maximum(d, 1e-3) + cx; v = fy * X[:, 1] / np.maximum(d, 1e-3) + cy
    view = P3 - c['pos']; dist = np.linalg.norm(view, axis=1); cosang = -(view @ n) / (dist + 1e-9)
    ok = (d > 0.25) & (u >= 2) & (u < c['w'] - 2) & (v >= 2) & (v < c['h'] - 2) & (cosang > 0.3)
    zi = np.clip((v / ZS).astype(int), 0, c['zb'].shape[0] - 1); zj = np.clip((u / ZS).astype(int), 0, c['zb'].shape[1] - 1)
    ok &= d < c['zb'][zi, zj] + 0.05
    return u, v, np.where(ok, cosang ** 2 / np.maximum(dist, 0.6), 0).astype(np.float32)

def sample(c, u, v):
    im, g = photo(c['file'])
    sx, sy = im.shape[1] / c['w'], im.shape[0] / c['h']
    uu = np.clip(u * sx - 0.5, 0, im.shape[1] - 1.001); vv = np.clip(v * sy - 0.5, 0, im.shape[0] - 1.001)
    u0, v0 = uu.astype(int), vv.astype(int); fu, fv = (uu - u0)[:, None], (vv - v0)[:, None]
    u1, v1 = np.minimum(u0 + 1, im.shape[1] - 1), np.minimum(v0 + 1, im.shape[0] - 1)
    px = im[v0, u0] * (1 - fu) * (1 - fv) + im[v0, u1] * fu * (1 - fv) + im[v1, u0] * (1 - fu) * fv + im[v1, u1] * fu * fv
    return px.astype(np.float32) * g

def fine_plane(kind):
    r = hires_box(kind)
    if r is None: return None
    mine, U, y0, y1, x0, x1 = r
    P = mine[0]['plane']
    Hc, Wc = y1 - y0, x1 - x0
    gv, gu = np.meshgrid(y0 + 0.5 + np.arange(Hc), x0 + 0.5 + np.arange(Wc), indexing='ij')
    Pc = P['origin'][None] + (gu.ravel() * PX)[:, None] * P['u'] + (gv.ravel() * PX)[:, None] * P['v']
    # how well each photo sees each 1 cm cell
    # (only where the scan shows this surface: what photos show past the room or on top of things is not copied)
    want = ndimage.binary_dilation(plane_src[kind][1], iterations=2)[y0:y1, x0:x1].ravel() if kind in plane_src else np.ones(Hc * Wc, bool)
    def seen_by(ci):
        c = cams[ci]
        _, _, sc = cam_view(c, Pc, P['n'])
        sc = np.where(want, sc, 0)
        idx = np.nonzero(sc)[0]
        return None if len(idx) < 200 else (idx, sc[idx] * photo_sharpness(c))
    cand = [(c, *r_) for c, r_ in zip(cams, spread(seen_by, len(cams))) if r_]
    if not cand: return None
    N = Hc * Wc
    best = np.zeros(N, np.float32)
    for _, idx, s in cand: np.maximum.at(best, idx, s)
    # as few photos as cover it: each next photo takes what it sees nearly as well as the best photo there
    label = np.full(N, -1); free = best > 0
    def gain(k):
        _, idx, s = cand[k]; m = free[idx] & (s >= 0.5 * best[idx]); return float(s[m].sum()), idx[m]
    ub = [float(s.sum()) for _, _, s in cand]
    order = []
    while True:
        k = int(np.argmax(ub))
        if ub[k] <= 0: break
        g, take = gain(k); ub[k] = g
        if g < max(ub) - 1e-9: continue          # (lazy: its gain dropped, try the next)
        if len(take) < 400: break
        label[take] = len(order); free[take] = False; order.append(k); ub[k] = 0
    # what is left: the photo that sees it best
    if free.any():
        bk = np.full(N, -1)
        for k, (_, idx, s) in enumerate(cand):
            m = free[idx] & (s >= best[idx] - 1e-9); bk[idx[m]] = k
        for k in np.unique(bk[free]):
            if k < 0: continue
            if k not in order: order.append(int(k))
            label[free & (bk == k)] = order.index(int(k))
    lab = label.reshape(Hc, Wc)
    # small islands of a photo go to the photo around them (where that one sees them)
    big = np.zeros_like(lab, bool)
    for j in range(len(order)):
        cc, n = ndimage.label(lab == j)
        if n:
            sz = ndimage.sum(np.ones_like(lab), cc, np.arange(1, n + 1))
            big |= np.isin(cc, np.nonzero(sz >= 1500)[0] + 1)
    if big.any():
        _, (iy, ix) = ndimage.distance_transform_edt(~big, return_indices=True)
        nl = lab[iy, ix]
        for j in range(len(order)):
            m = (~big) & (lab >= 0) & (nl == j)
            if not m.any(): continue
            _, idx, s = cand[order[j]]; sees = np.zeros(N, bool); sees[idx] = True
            mm = m.ravel() & sees; lab.ravel()[mm] = j
    # render at HI, photo by photo in that order, each one's exposure matched to what is already laid around it
    H, W = Hc * HI, Wc * HI
    img = np.zeros((H, W, 3), np.float32); have = np.zeros((H, W), bool)
    sub = (np.arange(HI) + 0.5) / HI
    def laid(j):
        c = cand[order[j]][0]
        m = lab == j
        if not m.any(): return None
        ring = ndimage.binary_dilation(m, iterations=6) & ~m
        cy_, cx_ = np.nonzero(m | ring)
        fy = (cy_[:, None, None] + sub[None, :, None]).repeat(HI, 2).reshape(-1)
        fx = (cx_[:, None, None] + sub[None, None, :]).repeat(HI, 1).reshape(-1)
        hy = (cy_[:, None, None] * HI + np.arange(HI)[None, :, None]).repeat(HI, 2).reshape(-1)
        hx = (cx_[:, None, None] * HI + np.arange(HI)[None, None, :]).repeat(HI, 1).reshape(-1)
        P3 = P['origin'][None] + ((x0 + fx) * PX)[:, None] * P['u'] + ((y0 + fy) * PX)[:, None] * P['v']
        u, v, sc = cam_view(c, P3, P['n'])
        ok = sc > 0
        col = np.zeros((len(P3), 3), np.float32); col[ok] = sample(c, u[ok], v[ok])
        return hy.astype(np.int32), hx.astype(np.int32), ok, col, m[hy // HI, hx // HI]
    for r_ in spread(laid, len(order)):
        if r_ is None: continue
        hy, hx, ok, col, inm = r_
        ov = ok & ~inm & have[hy, hx]
        gn = np.ones(3, np.float32)
        if ov.sum() > 200:
            a = img[hy[ov], hx[ov]]; b = col[ov]
            gn = np.clip(np.median(a + 0.01, 0) / np.median(b + 0.01, 0), 0.5, 2.0).astype(np.float32)
        w = ok & inm
        img[hy[w], hx[w]] = np.clip(col[w] * gn, 0, 1); have[hy[w], hx[w]] = True
    up = lambda a: np.repeat(np.repeat(a[y0:y1, x0:x1], HI, 0), HI, 1)
    hole = up(U)
    known = have & up(plane_src[kind][1] if kind in plane_src else ~U) & ~hole
    def base():      # the 1 cm fill, as it is when this is called
        b = (plane_src[kind][0] if kind in plane_src else mine[0]['img']).copy()
        for p in mine: b[p['R']] = p['img'][p['R']]
        return np.clip(up(b), 0, 1)
    return img, hole, known, base, (y0, x0), len(np.unique(lab[lab >= 0]))

def fine_source(img, known):
    """The clean real surface: no speckle, nothing lying on it (light and colour near the surface's usual)."""
    src = ndimage.binary_opening(known, iterations=3)
    if src.sum() < 2000: return src
    l = img.mean(-1); ch = img / np.maximum(img.sum(-1, keepdims=True), 1e-3)
    lm = np.median(l[src]); cm = np.median(ch[src], axis=0)
    la = np.percentile(np.abs(l[src] - lm), 75); ca = np.percentile(np.linalg.norm(ch[src] - cm, axis=-1), 75)
    src &= np.abs(ndimage.uniform_filter(l, 25) - lm) < 3 * la + 0.03
    src &= ndimage.uniform_filter(np.linalg.norm(ch - cm, axis=-1), 25) < 2.5 * ca + 0.01
    return ndimage.binary_erosion(ndimage.binary_opening(src, iterations=4), iterations=2)

def flatten(a, sig=12):
    lo = np.stack([ndimage.gaussian_filter(a[..., c], sig) for c in range(3)], -1)
    return np.clip(a / (lo + 0.02) * 0.5, 0, 1).astype(np.float32)

def fine_squares(flat, src, n=10):
    """Squares of clean surface to copy from: the sharpest (most grain, grout, plank edges) with no blot in them
    (a dark mark, a shadow, a smear from a blurred photo), not overlapping each other. Biggest size that gives 3."""
    lum = flat.mean(-1)
    hp = np.abs(lum - ndimage.gaussian_filter(lum, 2.0))
    med = np.median(lum[src]) if src.any() else 0.5
    blot = np.abs(ndimage.gaussian_filter(lum, 3) - med) > 0.12
    thin = (lum < 0.3) | (lum > 0.8)
    dt = ndimage.distance_transform_edt(src)
    for S in (160, 120, 88):
        ys, xs = np.nonzero(dt[::S // 4, ::S // 4] >= S / 2)
        ys, xs = ys * (S // 4), xs * (S // 4)
        cand = []
        for y, x in zip(ys, xs):
            y0, x0 = y - S // 2, x - S // 2
            if y0 < 0 or x0 < 0: continue
            bl = blot[y0:y0 + S, x0:x0 + S].mean()
            if bl > 0.02: continue
            # nor a thin thing lying there (a cable, a hair, a crumb): it would show again with every copy
            if thin[y0:y0 + S, x0:x0 + S].mean() > 0.002: continue
            cand.append((float(hp[y0:y0 + S, x0:x0 + S].mean()), y0, x0))
        cand.sort(reverse=True)
        if cand:
            keep = cand[0][0] * 0.6       # (no square much blurrier than the sharpest)
            cand = [c for c in cand if c[0] >= keep]
        out = []
        for _, y0, x0 in cand:
            if all(abs(y0 - a) >= S * 0.75 or abs(x0 - b) >= S * 0.75 for a, b in out): out.append((y0, x0))
            if len(out) >= n: break
        if len(out) >= 3:
            return [flat[y0:y0 + S, x0:x0 + S].copy() for y0, x0 in out], S
    return [], 0

def min_cut(err, axis):
    """Over an overlap strip, True where the new block wins: the least-error path across."""
    e = err if axis == 1 else err.T
    acc = e.copy()
    for r_ in range(1, len(e)):
        p_ = acc[r_ - 1]
        acc[r_] += np.minimum(np.minimum(p_, np.r_[p_[1:], np.inf]), np.r_[np.inf, p_[:-1]])
    m = np.zeros(e.shape, bool); k = int(np.argmin(acc[-1]))
    for r_ in range(len(e) - 1, -1, -1):
        m[r_, k:] = True
        if r_:
            lo, hi_ = max(k - 1, 0), min(k + 2, e.shape[1]); k = lo + int(np.argmin(acc[r_ - 1][lo:hi_]))
    return m if axis == 1 else m.T

def fine_quilt(flat, hole, src, sq, B=128, ov=32, ncand=300, seed=0):
    rng = np.random.default_rng(seed)
    out = flat.copy(); filled = src & ~hole
    ys, xs = np.where(hole)
    st = B - ov
    need = ndimage.binary_dilation(hole, iterations=4)
    used = {}; placed = {}; stack = np.stack(sq)
    for bi, by in enumerate(range(ys.min(), ys.max() + 1, st)):
        for bj, bx in enumerate(range(xs.min(), xs.max() + 1, st)):
            h = min(B, flat.shape[0] - by); w = min(B, flat.shape[1] - bx)
            if h < 8 or w < 8 or not need[by:by + h, bx:bx + w].any(): continue
            tgt = out[by:by + h, bx:bx + w]; fm = filled[by:by + h, bx:bx + w]
            near = [placed.get(q) for q in ((bi, bj - 1), (bi - 1, bj), (bi - 1, bj - 1), (bi - 1, bj + 1))]
            # (all candidates at once, compared only where something is already laid)
            cands = []; S_ = sq[0].shape[0]
            if S_ >= h and S_ >= w:
                es, eys, exs = rng.integers(len(sq), size=ncand), rng.integers(S_ - h + 1, size=ncand), rng.integers(S_ - w + 1, size=ncand)
                fy, fx = np.nonzero(fm[::2, ::2]); fy, fx = 2 * fy, 2 * fx
                ds = ((stack[es[:, None], eys[:, None] + fy, exs[:, None] + fx] - tgt[fy, fx]) ** 2).sum(-1).mean(1) if len(fy) else np.zeros(ncand)
                for e, ey, ex, d in zip(es.tolist(), eys.tolist(), exs.tolist(), ds.tolist()):
                    # not the same piece of the same square as a block beside it (that is how a repeat shows)
                    if any(q and q[0] == e and abs(q[1] - ey) < B // 2 and abs(q[2] - ex) < B // 2 for q in near): continue
                    key = (e, ey // 32, ex // 32)
                    cands.append((d * (1 + 0.35 * used.get(key, 0)), d, e, ey, ex, key))
            if not cands:          # (every piece was the one beside it: take any)
                e = int(rng.integers(len(sq))); E = sq[e]
                ey, ex = int(rng.integers(0, E.shape[0] - h + 1)), int(rng.integers(0, E.shape[1] - w + 1))
                cands = [(0, 0, e, ey, ex, (e, ey // 32, ex // 32))]
            cands.sort(key=lambda t: t[0])
            top = [t for t in cands if t[0] <= cands[0][0] * 1.1 + 1e-6][:8]
            _, _, e, ey, ex, key = top[int(rng.integers(len(top)))]
            used[key] = used.get(key, 0) + 1; placed[(bi, bj)] = (e, ey, ex)
            blk = sq[e][ey:ey + h, ex:ex + w]
            take = np.ones((h, w), bool); err = ((blk - tgt) ** 2).sum(-1)
            if fm[:, :ov].any(): take[:, :ov] &= min_cut(np.where(fm[:, :ov], err[:, :ov], 0), 1) | ~fm[:, :ov]
            if fm[:ov, :].any(): take[:ov, :] &= min_cut(np.where(fm[:ov, :], err[:ov, :], 0), 0) | ~fm[:ov, :]
            take &= hole[by:by + h, bx:bx + w] | ~fm
            sub_ = out[by:by + h, bx:bx + w]; sub_[take] = blk[take]
            filled[by:by + h, bx:bx + w] |= take
    return out

fine_note = {}
if FINE:
    t_f = time.time()
    dump = Path(os.environ['FINE_DUMP']) if os.environ.get('FINE_DUMP') else None
    if dump: dump.mkdir(parents=True, exist_ok=True)
    # (the floor only: on walls and ceilings the copied squares showed as ribs and mottling on plain paint)
    for kind in sorted({p['plane']['kind'] for p in patches} & {'floor'}):
        try:
            r = fine_plane(kind)
            if r is None: continue
            img, hole, known, base, (gy0, gx0), nphot = r
            src = fine_source(img, known)
            sq, S = fine_squares(flatten(img), src)
            if len(sq) < 3:
                fine_note[kind] = 'too little clean surface to copy: 1 cm fill kept'; continue
            B = S * 3 // 4
            q = fine_quilt(flatten(img), hole, src, sq, B=B, ov=B // 4)
            lama_in(); base = base()
            lb = np.stack([ndimage.gaussian_filter(base[..., c], 12) for c in range(3)], -1)
            res = img.copy(); res[hole] = np.clip(q * 2 * lb, 0, 1)[hole]
            for p in patches:
                if p['plane']['kind'] == kind: p['hi'] = (gy0, gx0, res)
            fine_note[kind] = f'{nphot} photos, {len(sq)} squares, {round(time.time() - t_f, 1)} s'
            if dump:
                for nm, a in (('img', img), ('base', base), ('fine', res)):
                    Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8)).save(dump / f'{kind}_{nm}.png')
                Image.fromarray((hole * 255).astype(np.uint8)).save(dump / f'{kind}_hole.png')
        except Exception as exc:  # noqa: BLE001 - the 1 cm fill stays
            fine_note[kind] = f'failed, 1 cm fill kept: {exc}'
        print('fine fill', kind, fine_note.get(kind), flush=True)
lama_in()

# the surfaces' processes hand over their patches (each picture only round its patch), this one puts them together
if MINE is not None:
    for p in patches:
        ys, xs = np.where(p['R'])
        if not len(ys): continue
        w = np.s_[max(ys.min() - 16, 0):ys.max() + 17, max(xs.min() - 16, 0):xs.max() + 17]
        for k in ('img', 'depth'): p[k] = (p[k].shape, w, p[k][w].astype(np.float32))
    note(f'part_{MINE}', {'patches': patches, 'plane_src': plane_src, 'backing': backing, 'ghosts': ghost_extra,
                          'parts': piece_parts, 'fine': fine_note})
    print('handed over', round(time.time() - t0, 1), 's', flush=True)
    sys.stdout.flush(); os._exit(0)
standing = patches; patches = [] if kids else patches
for pi, kid in kids.items():
    r_ = noted(f'part_{pi}', kid)
    if r_ is None: raise RuntimeError(f"surface {planes[pi]['kind']} failed")
    for p in r_['patches']:
        for k in ('img', 'depth'):
            if isinstance(p[k], tuple): shape, w, a = p[k]; p[k] = np.zeros(shape, np.float32); p[k][w] = a
    patches += r_['patches']; plane_src.update(r_['plane_src']); backing.update(r_['backing']); fine_note.update(r_['fine'])
    for n, st in r_['ghosts'].items(): ghost_extra.setdefault(n, set()).update(st)
    for n, st in r_['parts'].items(): piece_parts.setdefault(n, set()).update(st)
if kids: patches += standing; print('surfaces together', round(time.time() - t0, 1), 's', flush=True)
np.random.seed(100)

# A part of one piece (a chair's back against the wall) and the scan close round it stay when its neighbour moves: they
# do not hide with the neighbour, and the neighbour's patch, a few mm in front of the wall, does not cover them.
for n, st in piece_parts.items():
    if not st: continue
    from scipy.spatial import cKDTree
    near = cKDTree(ctr[sorted(st)])
    for m, other in ghost_extra.items():
        if m == n or not other: continue
        o = np.array(sorted(other)); o = o[near.query(ctr[o])[0] < 0.05]
        other.difference_update(o.tolist())
    sel = np.zeros(len(T), bool); sel[sorted(st)] = True
    Xp = sample_tris(sel, spacing=0.005)[0]
    for p in patches:
        P = p['plane']
        if not p['name'].startswith('piece__') or p['name'].split('__')[1] == piece_ids[n] or not P['kind'].startswith('wall'): continue
        q = Xp[np.abs((Xp - P['origin']) @ P['n']) < 0.15]
        u, v = ((q - P['origin']) @ P['u'] / PX).astype(int), ((q - P['origin']) @ P['v'] / PX).astype(int)
        ok = (u >= 0) & (v >= 0) & (u < p['R'].shape[1]) & (v < p['R'].shape[0])
        if not ok.any(): continue
        keep = np.zeros(p['R'].shape, bool); keep[v[ok], u[ok]] = True
        # (a patch is drawn in whole cells, one past its edge)
        keep = ndimage.binary_dilation(ndimage.binary_closing(np.pad(keep, 12), iterations=8)[12:-12, 12:-12], iterations=2 * CELL)
        if (keep & p['R']).any():
            print(p['name'], 'leaves', int((keep & p['R']).sum()), 'px to', piece_ids[n], flush=True)
            p['R'] = p['R'] & ~keep
patched = {}
for p in patches:
    U = patched.setdefault(id(p['plane']), np.zeros(p['R'].shape, bool)); U |= p['R']
for p in patches:
    P, R = p['plane'], p['R']
    # a cell is drawn if any of its pixels is in the patch, plus one cell under the surface's edge (no slivers)
    Hc, Wc = (R.shape[0] + CELL - 1) // CELL, (R.shape[1] + CELL - 1) // CELL
    Rp = np.zeros((Hc * CELL, Wc * CELL), bool); Rp[:R.shape[0], :R.shape[1]] = R
    cells = Rp.reshape(Hc, CELL, Wc, CELL).any((1, 3))
    cells = ndimage.binary_dilation(cells, iterations=1)
    cy, cx = np.where(cells)
    if not len(cy): continue
    y0, y1, x0, x1 = cy.min(), cy.max() + 1, cx.min(), cx.max() + 1
    # texture crop (pixels), edge pixels outside the patch keep the surface's own colour
    py0, py1, px0, px1 = y0 * CELL, min(y1 * CELL, R.shape[0]), x0 * CELL, min(x1 * CELL, R.shape[1])
    # (the whole patch lies inside the crop, so its nearest patch pixel does too)
    # past the patch's edge its cells show the scanned surface's own colour where there is one (so the cell steps do
    # not show against the scan around), else the nearest patch colour
    # (where another patch begins, its fill: the scan there may hide with a piece)
    Rc = R[py0:py1, px0:px1]; own = Rc | p['cov'][py0:py1, px0:px1]
    if P['kind'] == 'floor': Rc = patched[id(P)][py0:py1, px0:px1]; own = own | Rc
    _, (iy, ix) = ndimage.distance_transform_edt(~own, return_indices=True)
    crop = p['img'][py0:py1, px0:px1][iy, ix]
    if 'hi' in p:
        gy0, gx0, hi = p['hi']
        a0, b0 = (py0 - gy0) * HI, (px0 - gx0) * HI
        hcrop = np.repeat(np.repeat(crop, HI, 0), HI, 1)
        Rh = np.repeat(np.repeat(Rc, HI, 0), HI, 1)
        if a0 >= 0 and b0 >= 0:
            sub = hi[a0:a0 + hcrop.shape[0], b0:b0 + hcrop.shape[1]]
            if sub.shape == hcrop.shape: hcrop[Rh] = sub[Rh]
        crop = hcrop
    buf = io.BytesIO(); Image.fromarray((np.clip(crop, 0, 1) * 255).astype(np.uint8)).save(buf, 'JPEG', quality=85)
    # grid vertices of the cells
    vid = -np.ones((y1 - y0 + 1, x1 - x0 + 1), np.int64)
    corners = set()
    for yy, xx in zip(cy - y0, cx - x0):
        for a, b in ((0, 0), (1, 0), (0, 1), (1, 1)): corners.add((yy + a, xx + b))
    corners = np.array(sorted(corners)); vid[corners[:, 0], corners[:, 1]] = np.arange(len(corners))
    gu = (x0 + corners[:, 1]) * CELL * PX; gv = (y0 + corners[:, 0]) * CELL * PX
    dep = p['depth']; dy = np.clip((gv / PX).astype(int), 0, dep.shape[0] - 1); dx = np.clip((gu / PX).astype(int), 0, dep.shape[1] - 1)
    pos = P['origin'][None] + gu[:, None] * P['u'] + gv[:, None] * P['v'] + P['n'] * (dep[dy, dx] - SINK)[:, None]
    uv = np.stack([(gu / PX - px0) / (px1 - px0), (gv / PX - py0) / (py1 - py0)], 1)
    q = np.stack([vid[cy - y0, cx - x0], vid[cy - y0, cx - x0 + 1], vid[cy - y0 + 1, cx - x0 + 1], vid[cy - y0 + 1, cx - x0]], 1)
    idx = np.concatenate([q[:, [0, 1, 2]], q[:, [0, 2, 3]]])
    # face the room
    t0n = np.cross(pos[idx[0, 1]] - pos[idx[0, 0]], pos[idx[0, 2]] - pos[idx[0, 0]])
    if t0n @ P['n'] < 0: idx = idx[:, ::-1]
    items.append({'name': p['name'], 'pos': pos, 'uv': uv, 'idx': idx, 'jpeg': buf.getvalue()})
    listing.append({'name': p['name'], 'area_m2': round(float(R.sum() * PX * PX), 3), 'photo_share': round(p['seen'], 2),
                    'over_scan_m2': round(float((R & p['scan']).sum() * PX * PX), 3)})
# ---- backing: one coarse sheet per surface, just behind everything scanned or patched there and in its own colours.
# Where a wall steps, or bits hide with a piece, the scan and the patches can leave a slit seen from aside: the sheet
# shows through it as more wall or floor, never the empty space behind the room.
BACK_CELL = 10       # pixels
BACK_PAST = 0.3      # m
for kind, b in backing.items():
    P = b['P']; Hp, Wp = b['inside'].shape
    src, cov, _ = plane_src[kind]
    im = src.copy(); have = cov.copy()
    for p in patches:
        if p['plane'] is P: im[p['R']] = p['img'][p['R']]; have |= p['R']
    if have.sum() < 100: continue
    _, (iy, ix) = ndimage.distance_transform_edt(~have, return_indices=True)
    im = ndimage.gaussian_filter(im[iy, ix], (2, 2, 0))[::2, ::2]
    Hc, Wc = -(-Hp // BACK_CELL), -(-Wp // BACK_CELL)
    def blocks(a, fill):
        q = np.full((Hc * BACK_CELL, Wc * BACK_CELL), fill, a.dtype); q[:Hp, :Wp] = a
        return q.reshape(Hc, BACK_CELL, Wc, BACK_CELL)
    cells = blocks(b['inside'], False).any((1, 3)) & ~blocks(b['no'], False).any((1, 3))
    lev = blocks(np.minimum(np.where(np.isfinite(b['behind']), np.minimum(b['behind'], 0), 0.0), b['deep']), 0.0).min((1, 3))
    for p in patches:
        if p['plane'] is P: lev = np.minimum(lev, blocks(np.where(p['R'], p['depth'], 0.0), 0.0).min((1, 3)))
    lev = ndimage.minimum_filter(lev, size=3) - 0.015
    cy, cx = np.where(cells)
    if not len(cy): continue
    vl = np.pad(lev, ((1, 1), (1, 1)), mode='edge')
    vl = np.minimum(np.minimum(vl[:-1, :-1], vl[1:, :-1]), np.minimum(vl[:-1, 1:], vl[1:, 1:]))   # per grid corner
    vid = -np.ones((Hc + 1, Wc + 1), np.int64)
    for a, c in ((0, 0), (1, 0), (0, 1), (1, 1)): vid[cy + a, cx + c] = 0
    gy, gx = np.where(vid == 0); vid[gy, gx] = np.arange(len(gy))
    uu, vv = np.minimum(gx * BACK_CELL, Wp), np.minimum(gy * BACK_CELL, Hp)
    pos = P['origin'][None] + (uu * PX)[:, None] * P['u'] + (vv * PX)[:, None] * P['v'] + P['n'] * vl[gy, gx][:, None]
    if kind.startswith('wall'):
        # a wall's sheet runs on a little below the floor and above the ceiling: no slit past their edges
        pos = pos - np.where(gy == 0, BACK_PAST, 0.0)[:, None] * P['v'] + np.where(gy == Hc, BACK_PAST, 0.0)[:, None] * P['v']
    q = np.stack([vid[cy, cx], vid[cy, cx + 1], vid[cy + 1, cx + 1], vid[cy + 1, cx]], 1)
    idx = np.concatenate([q[:, [0, 1, 2]], q[:, [0, 2, 3]]])
    t0n = np.cross(pos[idx[:, 1]] - pos[idx[:, 0]], pos[idx[:, 2]] - pos[idx[:, 0]])
    if np.median(t0n @ P['n']) < 0: idx = idx[:, ::-1]
    uv = np.stack([uu / Wp, vv / Hp], 1)
    # where the sheet's edge lies deep (a recess by a corner), a rim from it up to the surface: no view past its side
    edge = np.concatenate([np.stack([vid[:-1, g], vid[1:, g]], 1) for g in (0, Wc)] + [np.stack([vid[g, :-1], vid[g, 1:]], 1) for g in (0, Hc)])
    edge = edge[(edge >= 0).all(1)]
    low = vl[gy, gx]; edge = edge[(low[edge] < -0.1).any(1)]
    if len(edge):
        rim = np.unique(edge); to = np.full(len(pos), -1); to[rim] = len(pos) + np.arange(len(rim))
        a, b = edge[:, 0], edge[:, 1]
        side = np.concatenate([np.stack([a, b, to[b]], 1), np.stack([a, to[b], to[a]], 1)])
        pos = np.concatenate([pos, pos[rim] - P['n'] * low[rim][:, None]]); uv = np.concatenate([uv, uv[rim]])
        idx = np.concatenate([idx, side, side[:, ::-1]])     # (seen from either side)
    buf = io.BytesIO(); Image.fromarray((np.clip(im, 0, 1) * 255).astype(np.uint8)).save(buf, 'JPEG', quality=80)
    items.append({'name': f'hole__{kind}__backing', 'pos': pos, 'uv': uv, 'idx': idx, 'jpeg': buf.getvalue()})
    print('backing', kind, len(idx), 'triangles', flush=True)
# ghost triangles per piece: hidden with the piece's spot once it moves
ghost_sets = {}
# (only what a patch was grown over is listed: the photo ghosts are in there, under their piece's spot)
for n, st in ghost_extra.items(): ghost_sets.setdefault(n, set()).update(st)
# as [chunk, a, b, c] (the triangle's vertices in its chunk), like the pieces list: the app trims the scan's torn
# fringe before it looks, so triangle numbers would not match there
ghost_list = {piece_ids[n]: [[int(TC[g])] + [int(x) for x in T[g] - kfs[TC[g]]['vertexOffset']] for g in sorted(st)] for n, st in ghost_sets.items()}
parts_list = {piece_ids[n]: [[int(TC[g])] + [int(x) for x in T[g] - kfs[TC[g]]['vertexOffset']] for g in sorted(st)] for n, st in piece_parts.items() if st}
print('ghost triangles per piece', {k: len(v) for k, v in ghost_list.items()}, flush=True)
# (in the .glb too, so the app has it with the patches: hidden with the piece's own triangles once it moves)
glb_write(out / 'patches.glb', items, {'ghosts': ghost_list})
if os.environ.get('PATCH_DEBUG'):
    import pickle
    pickle.dump({'floor': floor_dbg, 'plane_dbg': plane_dbg, 'patches': [{'name': p['name'], 'kind': p['plane']['kind'], 'R': p['R'], 'img': p['img'] if p['plane']['kind'] == 'floor' else None} for p in patches], 'planes': planes,
                 'best_plane': best_plane, 'ghost_extra': ghost_extra, 'piece_ids': piece_ids}, open(os.environ['PATCH_DEBUG'], 'wb'))
(out / 'patches.json').write_text(json.dumps({'patches': listing, 'floorY': floor_y, 'ceilingY': ceil_y, 'ghosts': ghost_list, 'parts': parts_list, 'fineFill': fine_note}, indent=1))
print(len(items), 'patches,', round((out / 'patches.glb').stat().st_size / 1e6, 1), 'MB,', round(time.time() - t0, 1), 's')
