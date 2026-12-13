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
import io, json, struct, sys, time
from pathlib import Path
import numpy as np
from PIL import Image
from scipy import ndimage, sparse
from scipy.sparse.linalg import spsolve

t0 = time.time()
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
    o3 = np.array([a[0] + n_in[0] * off, floor_y, a[1] + n_in[1] * off])
    planes.append({'kind': f'wall{i}', 'origin': o3, 'u': np.array([e[0], 0, e[1]]), 'v': np.array([0, 1, 0.]),
                   'n': np.array([n_in[0], 0, n_in[1]]), 'size': np.array([L, ceil_y - floor_y])})

# ---- cameras: depth maps of the whole scan, and of the scan without the furniture pieces ----
offs = np.array(CAMS['roomOffset']); ZS = 8
ptsP = np.concatenate([V[:, :3], ctr])  # vertices + centres
pt_piece = np.concatenate([np.full(nv, -1), piece_of])
# a vertex belongs to a piece if any of its triangles does
vp = np.full(nv, -1)
for k in range(3): vp[T[piece_of >= 0, k]] = piece_of[piece_of >= 0]
pt_piece[:nv] = vp
cams = []
for f in CAMS['frames']:
    if not (scan / f['file']).exists(): continue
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
    cams.append({'file': f['file'], 'w2c': w2c, 'K': f['K'], 'w': f['w'], 'h': f['h'], 'pos': c2w[:3, 3],
                 'zb': zbuf(inb), 'zb_bare': zbuf(inb & (pt_piece < 0))})
print(len(cams), 'photos', round(time.time() - t0, 1), 's', flush=True)
gains = {k['textureFile']: (k.get('colorGain') or [1, 1, 1]) for k in kfs}
photo_cache = {}
def photo(fname):
    if fname not in photo_cache:
        photo_cache[fname] = np.asarray(Image.open(scan / fname).convert('RGB')).astype(np.float32) / 255 * np.array(gains.get(fname, [1, 1, 1]), np.float32)
    return photo_cache[fname]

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
        im = photo(c['file'])
        sx, sy = im.shape[1] / c['w'], im.shape[0] / c['h']
        uu = np.clip((u[better] * sx).astype(int), 0, im.shape[1] - 1); vv = np.clip((v[better] * sy).astype(int), 0, im.shape[0] - 1)
        col[better] = im[vv, uu]; best[better] = sc[better]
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

def photo_fill(pc_col, keep, img, cov, R):
    """The photo colours of R's kept pixels, cleaned of specks and glare (median), at the exposure and white balance
    of the surface around the hole (one gain per patch), so a photo taken brighter does not leave a bright spot."""
    ring = ndimage.binary_dilation(R, iterations=6) & cov & ~R
    pc = np.nan_to_num(pc_col)
    full = np.zeros(R.shape + (3,)); full[R] = pc
    for ch in range(3): full[..., ch] = ndimage.median_filter(full[..., ch], size=5)
    pc = full[R]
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
    """The fine texture of the surface (paint, plaster, wood grain, tile speckle) without its light: the difference
    between the surface and its blur, taken from the biggest fully scanned square of it and laid over R mirrored, so
    a big patch is not a flat painted area."""
    H, W = R.shape
    dt = ndimage.distance_transform_edt(cov & ~ndimage.binary_dilation(R, iterations=8))
    r = int(min(dt.max(), 48))
    out = np.zeros(img.shape)
    if r < 8: return out
    # of the places a whole tile fits, the plainest one: no switch, stain or mark to repeat across the patch
    ys, xs = np.where(dt >= r)
    pick = np.random.default_rng(0).choice(len(ys), size=min(40, len(ys)), replace=False)
    best = None
    for q in pick:
        cy, cx = ys[q], xs[q]
        tile = img[cy - r:cy + r, cx - r:cx + r]
        if tile.shape[:2] != (2 * r, 2 * r): continue
        hp = tile - ndimage.gaussian_filter(tile, (6, 6, 0))
        e = float(np.percentile(np.abs(hp), 99.5))
        if best is None or e < best[0]: best = (e, hp)
    if best is None: return out
    hp = best[1]
    # only fine grain: anything strong enough to read as a mark is left out
    hp = np.where(np.abs(hp) > 0.05, 0, hp)
    t = np.concatenate([hp, hp[:, ::-1]], 1); t = np.concatenate([t, t[::-1]], 0)
    reps = (-(-H // t.shape[0]), -(-W // t.shape[1]), 1)
    return np.tile(t, reps)[:H, :W]

def surface_depth(known, R):
    """Offset of the patch from the flat plane at each pixel of R: the scanned surface's own offset at R's edge,
    flowing smoothly across (so the patch meets the scan at its level all round, no step or gap)."""
    Rb = ndimage.binary_dilation(R, iterations=2)
    k = np.where(Rb & ~R, known, np.nan)
    # just the band around the hole: median-cleaned so stray triangles do not pull the patch out
    if np.isnan(k).all(): return np.zeros(R.shape)
    med = np.nanmedian(k)
    k = np.where(np.abs(k - med) > 0.03, med, k)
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

patches = []
for P in planes:
    Wp, Hp = (P['size'] / PX).astype(int) + 1
    gu, gv = np.meshgrid((np.arange(Wp) + 0.5) * PX, (np.arange(Hp) + 0.5) * PX)
    P3 = P['origin'][None, None] + gu[..., None] * P['u'] + gv[..., None] * P['v']
    if P['kind'] in ('floor', 'ceiling'):
        inside = inside_poly(P3[..., 0].ravel(), P3[..., 2].ravel()).reshape(Hp, Wp)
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
    img = np.where(cnt[..., None] > 0, acc / np.maximum(cnt, 1)[..., None], np.nan)
    # surface pixels with no colour sample (closing) take their neighbours' colour
    gaps = cov_all & np.isnan(img[..., 0])
    if gaps.any():
        _, (iy, ix) = ndimage.distance_transform_edt(np.isnan(img[..., 0]), return_indices=True)
        img[gaps] = img[iy[gaps], ix[gaps]]
    img = np.nan_to_num(img)
    # what belongs to a piece (hidden with it) is not this surface once the piece moves
    pc = np.full((Hp, Wp), -1); pc[pv, pu] = piece_of[rep]
    # things standing just in front (furniture that stays): its gaps are hidden anyway
    fr = (d > FRONT[0]) & (d < FRONT[1]) & ~is_fill
    Xf, _, repf = sample_tris(fr, spacing=0.03)
    fu = ((Xf - P['origin']) @ P['u'] / PX).astype(int); fv = ((Xf - P['origin']) @ P['v'] / PX).astype(int)
    okf = (fu >= 0) & (fu < Wp) & (fv >= 0) & (fv < Hp)
    front = np.zeros((Hp, Wp), bool); front[fv[okf], fu[okf]] = True
    front = ndimage.binary_dilation(front, iterations=3)
    front_staying = np.zeros((Hp, Wp), bool); st = okf & (piece_of[repf] < 0)
    front_staying[fv[st], fu[st]] = True; front_staying = ndimage.binary_dilation(front_staying, iterations=3)

    # 1) holes already there
    holes = inside & ~cov_all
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
        pc_col = photo_colours(Pts, P['n'], bare=False)
        # a big gap is a part of the room no photo looked at squarely (glare, grazing views): photos there read as
        # bright smears, so it takes the surface's own light and grain instead
        # the floor too: shiny tiles throw back the window in every photo; its own pattern carried in reads truer
        if a_m2 > BIG_HOLE or P['kind'] == 'floor': pc_col[:] = np.nan
        seen = ~np.isnan(pc_col[:, 0])
        hidden = (R & front_staying).sum() / R.sum()
        seen = trust_photo(pc_col, img, cov_all, R)
        fill = carry_in(img, cov_all, R) if (a_m2 <= BIG_HOLE or P['kind'] == 'floor') else coarse_fill(img, cov_all, R)
        pf = photo_fill(pc_col, seen, img, cov_all, R); seen = no_glare(pf, seen, img, cov_all, R)
        fill[R] = np.where(seen[:, None], pf, fill[R])
        fill = seam_match(fill, img, cov_all, R)
        patches.append({'name': f"hole__{P['kind']}__{k}", 'plane': P, 'R': R, 'img': fill, 'seen': float(seen.mean()), 'depth': surface_depth(depth_known, R)})
    # 2) the spot each piece leaves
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
        surf = cov_all & ~R  # the surface left once the piece is gone
        Pts = P3[R]
        # a photo counts only if it saw the spot past the piece (the piece in the depth test): otherwise it shows the piece
        pc_col = photo_colours(Pts, P['n'], bare=False)
        if R.sum() * PX * PX > BIG_HOLE: pc_col[:] = np.nan
        seen = trust_photo(pc_col, img, surf, R)
        fill = carry_in(img, surf, R) if (R.sum() * PX * PX <= BIG_HOLE or P['kind'] == 'floor') else coarse_fill(img, surf, R)
        pf = photo_fill(pc_col, seen, img, surf, R); seen = no_glare(pf, seen, img, surf, R)
        fill[R] = np.where(seen[:, None], pf, fill[R])
        fill = seam_match(fill, img, surf, R)
        patches.append({'name': f"piece__{pid}__{P['kind']}", 'plane': P, 'R': R, 'img': fill, 'seen': float(seen.mean()), 'depth': surface_depth(np.where(surf, depth_known, np.nan), R)})
    print(P['kind'], 'done', len(patches), 'patches so far', round(time.time() - t0, 1), 's', flush=True)

# ---- GLB: one mesh per patch, cells of CELL px, textured with the patch's crop ----
def glb_write(path, items):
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
    gl = {'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': list(range(len(nodes)))}], 'nodes': nodes, 'meshes': meshes,
          'materials': mats, 'images': imgs, 'textures': texs, 'samplers': [{'magFilter': 9729, 'minFilter': 9729, 'wrapS': 33071, 'wrapT': 33071}],
          'buffers': [{'byteLength': len(blob)}], 'bufferViews': views, 'accessors': acc}
    js = json.dumps(gl).encode(); js += b' ' * (-len(js) % 4)
    path.write_bytes(struct.pack('<III', 0x46546C67, 2, 28 + len(js) + len(blob)) + struct.pack('<II', len(js), 0x4E4F534A) + js + struct.pack('<II', len(blob), 0x004E4942) + blob)

items, listing = [], []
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
    crop = p['img'][py0:py1, px0:px1]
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
    listing.append({'name': p['name'], 'area_m2': round(float(R.sum() * PX * PX), 3), 'photo_share': round(p['seen'], 2)})
glb_write(out / 'patches.glb', items)
(out / 'patches.json').write_text(json.dumps({'patches': listing, 'floorY': floor_y, 'ceilingY': ceil_y}, indent=1))
print(len(items), 'patches,', round((out / 'patches.glb').stat().st_size / 1e6, 1), 'MB,', round(time.time() - t0, 1), 's')
