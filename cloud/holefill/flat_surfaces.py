"""The room's ceiling and walls as clean flat pictures, made of all the scan's photos together.

The scanned mesh shows a wall as many small bits, each cut from one photo: their exposures differ (clouds, hard steps),
a lens flare is burnt in, depth errors round a lamp tear the ceiling into shards, and its edges are ragged. Here every
photo is laid straight onto the flat surface it shows, and one picture is made of them:

  where      a photo counts where it sees the surface itself: nothing the scan has stands between
  exposure   each photo gets its own gain, so that all of them agree where they overlap
  outliers   what only one photo shows (a flare, a passing shadow, a reflection) is outvoted by the others
  seams      fine detail comes from the one photo that sees a spot best, its broad tone from all of them (a screened
             Poisson solve), so where two photos meet nothing shows
  holes      what no photo saw takes the scan's own picture, else the hole patches', else the tone round it

A surface is a plane fitted to the scan. Its corners are where the planes meet: walls and ceiling close without slits.
A second, grey picture says for each spot how far before the plane the scan is still the surface itself (it swells out
towards furniture, sags round a lamp): the app draws the flat picture in place of that. 0: no picture there, the room
goes on behind the surface (a window's recess, an open doorway).

usage: flat_surfaces.py <scan dir> <cameras.json> <walls.json> [out .glb, default <scan>/holefill/flat.glb]
  walls.json: the walls as the app has them, inner ones too (wall_openings.mjs walls)
Writes one node per surface ("sheet__ceiling", "sheet__wall<i>"), all in one picture; extras: { mask: image number,
planes: {...} }.
"""
import io, json, os, struct, sys, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import cv2
import numpy as np
from PIL import Image
from scipy import fft, ndimage

PX = 0.004           # m: a pixel of the picture (coarser for a room whose surfaces would not fit)
MOST = 5e6           # pixels in all
CELL = 0.02          # m: a cell of the coarse maps (who sees what, tones, mask)
ON = 0.035           # m: scan this close to the plane is the surface
RECESS = (0.12, 2.0) # m: scan this far behind the plane, and none on it: the room goes on there (a wall bows by less)
WALL_AT = (-0.3, 0.9) # m: a wall is looked for so far behind and before the outline
SWELL = 0.15         # m: scan this little before a wall, in the wall's own colours, is the wall itself
BOW = 0.25           # m: ...and this little, where most of the patch is as near as that
STEEP = 0.025        # m: ...where it rises from the wall no more than this from one cell to the next: a thing's edge is steeper
SAG = 0.3            # m: scan this little below the ceiling, with nothing under it, is the ceiling itself
HANG = 0.7           # m: ...and this little, where it has its colours: shreds round a lamp
THIN = 0.008         # m: ...where a thing stands on it only this
SURE = 0.2           # m: where the scan has no wall so far round, a photo may show a mirror or glass before it: not asked
NEAR = 0.3           # m: behind what stands this close before a surface no photo is asked, only what is round it
CORNER = 0.12        # m: scan so near two surfaces, both distances together, is their rounded corner
ROUND = 0.3          # m: ...or this near, where it has the colour of one of them
OUTWARD = (0.15, 0.08) # m: a corner that stands out into the room is cut off aslant so near it, so far before a wall
PIPE_OUT = 0.2       # m: a pipe up a corner stands out no farther
SHADE = 0.2          # (log) ...the hue of a shade in the corner under the ceiling differs from the wall's by no more
EDGE = 0.05          # m: so near a wall's end the scan's own colour is not asked
RIM = 0.16           # m: so near its end a ceiling's picture may show the wall under it
OTHER = (0.15, 0.7)  # (log) a hue, a light so far from the rest of a patch: both together tell another thing
STAIN = (0.12, 0.05) # (log) behind a thing, scan of a hue so far from the wall's round it is in the thing's colours; a hole patch keeps but
                     # so much of its own
THERE = 0.25         # of a surface the scan must have so much on its plane, or it gets no picture (0.35 to 0.95 in plain rooms)
BARE = 0.3           # m2: of a surface something must show at least so much
ROD = 12             # cells: a thin thing on a wall is at least so long
SPECK = (0.02, 0.004) # m2: a bit of scan this small that floats by a surface, joined to nothing, is no thing; one on it
SHRED = (0.08, 0.125) # m2, m: a loose bit no larger that stands no farther before a wall, in the wall's colours, is the wall's
SHUT, FAR = 40, 0.7  # the grey picture: from this value on there is a picture, and its white is this far (m) before the plane
HUES = 0.15          # a photo's white balance differs from the others' by no more (log)
CORES = int(os.environ.get('PATCH_CORES') or os.cpu_count() or 1)
FLOOR_LOG = 0.03     # tones are compared as log(colour + this): noise in the dark says little


def say(*a):
    print(*a, round(time.time() - t0, 1), 's', flush=True)


# ---------------------------------------------------------------- the scan
def load_scan(scan):
    pre = json.loads((scan / 'room-preview.json').read_text())
    man = pre['metadata']['scanMesh']
    raw = (scan / 'mesh.bin').read_bytes()
    _, ver, nv, ni = struct.unpack('<4I', raw[:16])
    fpv = 11 if ver == 2 else 8
    V = np.frombuffer(raw, np.float32, nv * fpv, 16).reshape(nv, fpv)
    I = np.frombuffer(raw, np.uint16, ni, 16 + nv * fpv * 4).astype(np.int64)
    T, C = [], []
    for n, k in enumerate(man['keyframes']):
        t = I[k['indexOffset']:k['indexOffset'] + k['indexCount']].reshape(-1, 3) + k['vertexOffset']
        T.append(t); C.append(np.full(len(t), n))
    return man, V, np.concatenate(T), np.concatenate(C)


def points_on(scan, man, V, T, C, spacing=0.012, photos={}):
    """Points all over the scan: where, which way it looks there, and the colour the app shows."""
    A, B, D = (V[T[:, k], :3].astype(float) for k in range(3))
    n = np.cross(B - A, D - A)
    area = 0.5 * np.linalg.norm(n, axis=1)
    n /= 2 * area[:, None] + 1e-12
    count = np.clip(np.ceil(area / spacing ** 2), 1, 400).astype(int)
    rep = np.repeat(np.arange(len(T)), count)
    rng = np.random.default_rng(0)
    s, r = np.sqrt(rng.random(len(rep))), rng.random(len(rep))
    w = np.stack([1 - s, s * (1 - r), s * r], 1)
    X = sum(w[:, k, None] * V[T[rep, k]] for k in range(3))
    colour = np.full((len(rep), 3), np.nan, np.float32)
    # (the triangles come photo by photo: each photo's points are one run)
    whose = C[rep]
    starts = np.nonzero(np.diff(whose, prepend=-1))[0]
    def paint(run):
        c, m = whose[run[0]], slice(*run)
        path = scan / man['keyframes'][c]['textureFile']
        if c not in photos: photos[c] = cv2.imread(str(path)) if path.exists() else None
        im = photos[c]
        if im is None: return
        u = np.clip((X[m, 3] * im.shape[1]).astype(int), 0, im.shape[1] - 1)
        v = np.clip((X[m, 4] * im.shape[0]).astype(int), 0, im.shape[0] - 1)
        gain = X[m, 8:11] if V.shape[1] == 11 else np.array([man['keyframes'][c].get('colorGain') or [1, 1, 1]])
        colour[m] = np.clip(im[v, u, ::-1] / 255.0 * np.where(gain > 0, gain, 1), 0, 1)
    with ThreadPoolExecutor(CORES) as pool: list(pool.map(paint, zip(starts, np.append(starts[1:], len(rep)))))
    return X[:, :3], n[rep], colour, rep


# ---------------------------------------------------------------- the planes
def most_at(d):
    """Where most of the points `d` lie, to a centimetre."""
    lo = d.min()
    hist = np.bincount(((d - lo) / 0.01).astype(int)).astype(float)
    return lo + 0.01 * (np.argmax(ndimage.uniform_filter1d(hist, 3)) + 0.5)


def plane_through(s, t, d, w):
    """d = c0 + c1 s + c2 t through the points most agree on."""
    c = np.array([most_at(d), 0.0, 0.0])
    M = np.stack([np.ones_like(s), s, t], 1)
    for reach in (0.08, 0.06, 0.04, 0.03, 0.03, 0.03):
        off = d - M @ c
        k = w * np.clip(1 - (off / reach) ** 2, 0, None) ** 2
        if k.sum() <= 0: break
        c = np.linalg.solve(M.T @ (M * k[:, None]) + np.diag([1e-9, 1e-3 * k.sum(), 1e-3 * k.sum()]), M.T @ (d * k))
    return c


def surfaces_of(poly, high, P, N, missing=()):
    """The ceiling and the walls as planes { name, o, u, v, n (into the room), size }, u and v along the picture. Those of
    `missing` (names) lie where the room outline has them, whatever the scan has there."""
    turn = 1 if sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(poly, np.roll(poly, -1, 0))) > 0 else -1
    ones = np.ones(len(P))
    near = (np.abs(N[:, 1]) > 0.9) & (P[:, 1] > high - 0.3)
    mid = poly.mean(0)
    top = plane_through(P[near, 0] - mid[0], P[near, 2] - mid[1], P[near, 1], ones[near]) if near.sum() > 500 and 'ceiling' not in missing else np.array([high, 0, 0])
    walls = []       # as (point, normal): n . x = k
    for a, b in zip(poly, np.roll(poly, -1, 0)):
        length = np.linalg.norm(b - a); e = (b - a) / length
        n = np.array([-e[1], e[0]]) * turn
        d = (P[:, 0] - a[0]) * n[0] + (P[:, 2] - a[1]) * n[1]
        along = (P[:, 0] - a[0]) * e[0] + (P[:, 2] - a[1]) * e[1]
        m = (np.abs(N[:, 0] * n[0] + N[:, 2] * n[1]) > 0.85) & (d > WALL_AT[0]) & (d < WALL_AT[1]) & (along > 0) & (along < length)
        # (which of the flat things along it is the wall tells its top: over windows' recesses, over the furniture before it)
        above = m & (P[:, 1] > high - 0.5) & (P[:, 1] < high - 0.04)
        if above.sum() > 200: m &= np.abs(d - most_at(d[above])) < 0.1
        c = plane_through(along[m], P[m, 1], d[m], ones[m]) if m.sum() > 400 and f'wall{len(walls)}' not in missing else np.zeros(3)
        # d - c1 along - c2 y = c0, as one normal
        q = np.array([n[0] - c[1] * e[0], -c[2], n[1] - c[1] * e[1]])
        size = np.linalg.norm(q)
        walls.append((q / size, (c[0] + a[0] * n[0] + a[1] * n[1] - c[1] * (a @ e)) / size))
    up = np.array([-top[1], 1.0, -top[2]])
    ceiling = (-up / np.linalg.norm(up), -(top[0] - top[1] * mid[0] - top[2] * mid[1]) / np.linalg.norm(up))
    low = (N[:, 1] > 0.9) & (np.abs(P[:, 1]) < 0.15)
    floor = (np.array([0, 1.0, 0]), float(np.median(P[low, 1])) if low.sum() > 500 else 0.0)
    meet = lambda *planes: np.linalg.solve(np.stack([p[0] for p in planes]), np.array([p[1] for p in planes]))
    count = len(poly)
    out = []
    def add(name, corners, u, n):
        u = u - n * (u @ n); u /= np.linalg.norm(u)
        v = np.cross(n, u); v *= 1 if name == 'ceiling' or v[1] > 0 else -1
        at = np.stack([corners @ u, corners @ v], 1)
        lo, hi = at.min(0), at.max(0)
        o = corners[0] + u * (lo[0] - at[0, 0]) + v * (lo[1] - at[0, 1])
        out.append({'name': name, 'o': o, 'u': u, 'v': v, 'n': n, 'size': hi - lo, 'corners': corners, 'at': at - lo})
    longest = np.argmax([np.linalg.norm(b - a) for a, b in zip(poly, np.roll(poly, -1, 0))])
    e = poly[(longest + 1) % count] - poly[longest]
    add('ceiling', np.stack([meet(ceiling, walls[i - 1], walls[i]) for i in range(count)]), np.array([e[0], 0, e[1]]) / np.linalg.norm(e), ceiling[0])
    for i in range(count):
        before, own, after = walls[i - 1], walls[i], walls[(i + 1) % count]
        e = poly[(i + 1) % count] - poly[i]
        add(f'wall{i}', np.stack([meet(own, before, floor), meet(own, after, floor), meet(own, after, ceiling), meet(own, before, ceiling)]),
            np.array([e[0], 0, e[1]]) / np.linalg.norm(e), own[0])
    return out


def is_there(S, P, N):
    """Whether the scan has this surface where the plane is. In a room of many niches, or with a ceiling in steps, the
    outline's wall is none: photos laid on it would show what is behind or before it."""
    q = P - S['o']; s, t = np.floor(q @ S['u'] / 0.05).astype(int), np.floor(q @ S['v'] / 0.05).astype(int)
    w, h = np.ceil(S['size'] / 0.05).astype(int)
    m = (np.abs(q @ S['n']) < ON) & (np.abs(N @ S['n']) > 0.7) & (s >= 0) & (t >= 0) & (s < w) & (t < h)
    share = len(np.unique(t[m] * w + s[m])) / max(1, inside_of(S['at'], w, h, 0.05).sum())
    if share < THERE: print(S['name'], 'left as scanned: only', round(share, 2), 'of it is where the plane is')
    elif os.environ.get('FLAT_DEBUG'): print(S['name'], 'there:', round(share, 2))
    return share >= THERE


def inside_of(at, w, h, cell):
    """Which cells of a surface's picture lie inside its outline."""
    m = np.zeros((h, w), np.uint8)
    cv2.fillPoly(m, [np.round(at / cell * 16 - 8).astype(np.int32)], 1, shift=4)
    return m > 0


# ---------------------------------------------------------------- what the scan has at each surface
def looks_like(S, P, N, colour, elsewhere, haunted, pipes):
    """What the scan has at a surface, a map of its cells each: `open` the room goes on behind it; `tone` its own colour,
    where `toned`; `reach` how far before the plane it is still the surface itself; `thing` something stands on it;
    `behind` photos cannot be trusted. `elsewhere`: the points of another surface (the walls under a ceiling's edge are no
    things on it), `haunted`: those that show a piece's colours on what is behind it, `pipes`: a pipe's in a corner."""
    w, h = S['cells']
    above = S['name'] == 'ceiling'
    q = P - S['o']
    s, t, d = q @ S['u'], q @ S['v'], q @ S['n']
    m = (s >= 0) & (t >= 0) & (s < w * CELL) & (t < h * CELL) & (d > -RECESS[1]) & (d < 1.0)
    cell = (t[m] / CELL).astype(int) * w + (s[m] / CELL).astype(int)
    d, face, col, elsewhere, haunted, pipes = d[m], N[m] @ S['n'], LOG(colour[m]), elsewhere[m], haunted[m], pipes[m] & (d[m] > THIN)
    shown = np.isfinite(col[:, 0])
    count = lambda k: np.bincount(cell[k], minlength=w * h).reshape(h, w)
    def toned(k):
        many = count(k)
        return np.stack([np.bincount(cell[k], col[k, c], w * h) for c in range(3)], -1).reshape(h, w, 3).astype(np.float32) / np.maximum(1, many)[..., None], many > 0
    def farthest(k):
        out = np.zeros(w * h, np.float32); np.maximum.at(out, cell[k], np.abs(d[k]).astype(np.float32)); return out.reshape(h, w)
    facing = np.abs(face) > 0.7
    flat = (np.abs(d) < ON) & facing & ~pipes
    on = count(flat) > 0
    clean, known = toned(flat & shown & ~haunted)
    def usual(a, there=known):
        """What most of the surface (where it is `there`) half a metre round a cell is like."""
        a = spread_in(a.astype(np.float32).reshape(h, w, -1), there)[::2, ::2]
        return cv2.resize(ndimage.median_filter(a, (13, 13, 1)), (w, h), interpolation=cv2.INTER_LINEAR).reshape(h, w, -1)
    plain = np.abs(clean - usual(clean)).max(-1)
    # each point's colour beside the surface's round it: another hue, lighter or darker
    around = cv2.GaussianBlur(spread_in(clean, known), (0, 0), 0.05 / CELL).reshape(-1, 3)[cell]
    off = col - around
    light = off.mean(1); hue = np.abs(off - light[:, None]).max(1)
    dim = np.clip(np.exp(around.mean(1)) * 4, 0.12, 0.5) / 0.5   # (in the dark all colours are alike: closer, then)
    alike = shown & ~pipes & (hue < 0.12 * dim) & (np.abs(light) < 0.3 * np.maximum(dim, 0.5))
    def is_surface(bits, mask, most=0.25):
        """The patches of `mask` (cells) whose `bits` (points), all in all, look as the surface round them does."""
        tones, has = toned(bits)
        label, n = ndimage.label(mask & has)
        if not n: return mask & False
        there = spread_in(clean, known)
        apart = cv2.GaussianBlur(there, (0, 0), 0.05 / CELL)
        each = np.stack([ndimage.median(tones[..., c] - apart[..., c], label, np.arange(n + 1)) for c in range(3)], -1)
        each[0] = 9
        lit = each.mean(1)
        # (in the dark all colours are alike: there they must agree better)
        dark = np.clip(np.exp(ndimage.median(apart.mean(-1), label, np.arange(n + 1))) * 4, 0.12, 0.5)
        return ((np.abs(lit) < np.minimum(most, dark)) & (np.abs(each - lit[:, None]).max(1) < 0.12 * dark / 0.5))[label]

    # a hole in it: the room goes on there. (A door's leaf or a niche's edge a little behind is the surface yet, and so is
    # what lies but a hand behind it in its own colours: there the scan is wrong)
    deep = d < -RECESS[0]
    level = ndimage.binary_closing(on | (count((d < -ON) & ~deep) > 0), iterations=2)
    wrong = is_surface(deep & (d > -SWELL) & shown, count(deep & (d > -SWELL) & facing) > 0.6 * np.maximum(1, count(deep)), 0.5)
    level |= wrong
    if above: level |= (count((d > ON) & (d < 0.9)) > 0) | (count(deep & (d > -0.2)) > 0)
    gone = ndimage.binary_closing(np.pad((count(deep) > 0) & ~level, 4), iterations=3)[4:-4, 4:-4] & ~level
    gone = ndimage.binary_opening(gone, iterations=2)
    label, n = ndimage.label(gone)
    size = np.bincount(label.ravel(), minlength=n + 1) * CELL ** 2
    size[0] = 0
    # (all of it seen straight on, not far behind and just like the surface round it: the scan sags there)
    tones, has = toned(deep & shown)
    apart = tones - cv2.GaussianBlur(spread_in(clean, known), (0, 0), 0.05 / CELL)
    for k in np.nonzero(size > 0.06)[0]:
        here, those = (label == k) & has, deep & (label == k).ravel()[cell]
        if above or not here.any() or not those.any(): continue
        tint = np.median(apart[here], 0)
        if (np.percentile(-d[those], 90) < SAG and np.median(np.abs(face[those])) > 0.85 and abs(tint.mean()) < 0.3
                and np.abs(tint - tint.mean()).max() < 0.1 and np.median(np.abs(apart[here] - tint)) < 0.08):
            size[k] = 0; wrong |= label == k
    gone = (size > 0.06)[label]
    # (right up to where the scan has the surface: its own edge shows, not a line drawn round it)
    # (its frame too: the scan has that sharp, the photos show it from all sides. It has another colour than the wall a little
    # farther off: what is but lighter or darker is the wall in the window's light)
    beside = clean - usual(clean, known & ~ndimage.binary_dilation(gone, iterations=5))
    lit = beside.mean(-1)
    frame = ndimage.binary_closing(known & (np.abs(beside).max(-1) > 0.25) & ((np.abs(beside - lit[..., None]).max(-1) > 0.1) | (np.abs(lit) > 0.5)))
    gone = ndimage.binary_dilation(gone, iterations=7, mask=(~on & ~wrong) | frame) if not above else gone
    if not above:
        # an open doorway: nothing at all scanned from the floor up, as wide and high as a door
        none = ndimage.binary_opening(~level & (count(deep | (d > ON)) == 0), iterations=3)
        label, n = ndimage.label(none)
        for k, (ys, xs) in enumerate(ndimage.find_objects(label), 1):
            wide, tall = (xs.stop - xs.start) * CELL, ys.stop * CELL
            if ys.start * CELL < 0.15 and 0.6 < wide < 1.5 and tall > 1.7 and (label[ys, xs] == k).mean() > 0.7: gone |= label == k

    # what the scan has a little before it: the surface itself, or a thing on it
    top = HANG if above else SWELL
    front = ((d > ON) | pipes) & shown & ~elsewhere
    if above:
        # all that hangs there with nothing under it, but no cupboard's top (it looks up), and at the walls only what
        # looks down as the ceiling does: there are curtain rods and an air conditioner
        wall = ndimage.distance_transform_edt(np.pad(S['inside'], 1))[1:-1, 1:-1].ravel()[cell] * CELL
        same = front & (((d < SAG) & (((face > 0.7) & (hue < 0.25)) | (wall > 0.25)))
                        | ((d < top) & (wall > 0.25) & (hue < 0.25) & (np.abs(light) < 0.7)))
        under = ndimage.binary_dilation(count(front & ~same & (d > SAG)) > 2, iterations=2)
        # (a cupboard's top is larger than a shred that looks up)
        tops = ndimage.binary_opening(count(front & (d < top) & (face < -0.5)) > 0.3 * np.maximum(1, count(front & (d < top))), iterations=4)
        own = (count(same) > 0) & ~under & ~ndimage.binary_dilation(tops, iterations=3)
        rise = ndimage.maximum_filter(farthest(same), 7)   # (a shred's corners reach past the points on it)
    else:
        same = front & (d < top) & alike
        rise = farthest(same)
        may = (count(same) > 2 * count(front & (d < top) & ~alike)) & (rise > 0)
        # it swells out of the flat wall, little by little; or a whole patch of it stands off, the wall's colours all over
        own, high = on.copy(), np.where(on & ~(may & (rise < ON + STEEP)), 0, rise)
        close = may & (ndimage.distance_transform_edt(~known) * CELL < 0.2)
        for _ in range(12):
            more = close & ~own & (rise - ndimage.maximum_filter(np.where(own, high, -9), 3) < STEEP)
            if not more.any(): break
            own |= more
        own = own & (rise > 0) & ((rise < ON + STEEP) | ~on)
        # (where most of a patch is that near, all of it is: a wall does not end half way in a dent of the scan)
        rest = front & ~pipes & (d < BOW) & (face > 0.7)
        whole = is_surface(rest, (count(rest) > 0.6 * np.maximum(1, count(front & (d < NEAR)))) & (count(rest) > 0))
        label, n = ndimage.label(whole)
        close = np.bincount(label.ravel(), (count(rest & (d < top)) > 0.5 * count(rest)).ravel(), n + 1) > 0.6 * np.bincount(label.ravel(), minlength=n + 1)
        whole = ndimage.binary_opening(whole & close[label], iterations=3)
        own |= whole; same |= rest & whole.ravel()[cell]
        # (all of what stands off there in about the wall's colours goes with the most of it: no holes, and no shreds left)
        tones, has = toned(rest)
        apart = tones - cv2.GaussianBlur(spread_in(clean, known), (0, 0), 0.05 / CELL); lit = apart.mean(-1)
        off_ = has & (farthest(rest) > 0.05) & (np.abs(lit) < 0.7) & (np.abs(apart - lit[..., None]).max(-1) < 0.13)
        label, n = ndimage.label(ndimage.binary_opening(ndimage.binary_closing(off_, iterations=2), iterations=4))
        many = np.bincount(label.ravel(), minlength=n + 1); mine = np.bincount(label.ravel(), own.ravel(), n + 1) / np.maximum(many, 1)
        both = many * CELL ** 2 > 0.05; both[0] = False
        if os.environ.get('FLAT_DEBUG'): print(S['name'], 'stands off (m2, share taken):', [(round(m * CELL ** 2, 2), round(float(a), 2)) for m, a in zip(many[both], mine[both])])
        own |= (both & (mine >= 0.5))[label]; own &= ~(both & (mine < 0.5))[label]
        # (but no thing that it touches, a chair before a curtain say, which the scan has on the wall behind it once more:
        # of another hue and light than the most of it)
        shine = tones.mean(-1); tint = tones - shine[..., None]
        label, n = ndimage.label(own & has & (farthest(same | rest) > 0.06))
        if n:
            most = np.stack([ndimage.median(a, label, np.arange(n + 1)) for a in (*np.moveaxis(tint, -1, 0), shine)], -1)[label]
            differs = np.abs(tint - most[..., :3]).max(-1) / OTHER[0] + np.abs(shine - most[..., 3]) / OTHER[1]
            odd = ndimage.binary_opening(ndimage.binary_closing((label > 0) & (differs > 1.2)), iterations=3)
            if os.environ.get('FLAT_DEBUG') and odd.any(): print(S['name'], 'a thing before it', round(float(odd.sum() * CELL ** 2), 2), 'm2 of', round(float((label > 0).sum() * CELL ** 2), 2))
            own &= ~ndimage.binary_dilation(odd)
        same = (same | rest) & own.ravel()[cell]; rise = farthest(same)
    other = front & (d < NEAR) & ~(same & own.ravel()[cell])
    limit = np.full(w * h, 1.0, np.float32); np.minimum.at(limit, cell[other], d[other].astype(np.float32))
    # (specks are none, but a curtain's rod is, thin as it is)
    def no_speck(m):
        label, n = ndimage.label(m, np.ones((3, 3)))
        return ndimage.binary_opening(m) | (m & (np.bincount(label.ravel(), minlength=n + 1) >= ROD)[label])
    thing = no_speck(count(other) > 0)
    own &= ~(thing & (count(other) > count(front & ~other)))
    reach = np.where(own, rise + 0.01, 0)
    reach = np.where(own, reach, np.minimum(ndimage.maximum_filter(reach, 3), limit.reshape(h, w) - 0.005))
    piped = ndimage.binary_closing(np.pad(count(pipes) > 0, 3), iterations=3)[3:-3, 3:-3]
    back = ((reach <= ON) & (count(other) > count(front & ~other))) | piped   # (a thing goes back right to the wall)
    reach = np.clip(cv2.GaussianBlur(np.clip(reach, ON, max(top, BOW)).astype(np.float32), (0, 0), 0.7), ON, max(top, BOW))
    # (what is on it but thin, a frame or a switch, stays the scan's too: in other colours than the wall round it, and
    # raised off what is round it)
    lies = np.bincount(cell[flat], d[flat], w * h).reshape(h, w) / np.maximum(1, count(flat))
    thin = known & (lies - usual(lies)[..., 0] > 0.008) & (plain > 0.35)
    thin = ndimage.binary_dilation(ndimage.binary_opening(ndimage.binary_closing(thin)))
    # (not in a corner: dark there is but its shade)
    thin &= ndimage.distance_transform_edt(np.pad(S['inside'], 1))[1:-1, 1:-1] * CELL > CORNER
    reach = np.where(back | thin, THIN, reach).astype(np.float32)
    # the scan's own picture of it, with what it has a little before and behind it
    skin = shown & ~haunted & ~pipes & ((flat & ~thin.ravel()[cell]) | (same & own.ravel()[cell]) | ((d < -ON) & (d > -SWELL) & facing & level.ravel()[cell]))
    tone, known = toned(skin)
    # (at its very ends the scan has the corner's crease, or the next wall's colour)
    if not above: known &= ndimage.distance_transform_edt(np.pad(S['inside'], 1))[1:-1, 1:-1] * CELL > EDGE
    # behind a thing that close no photo is asked: at its edges they show the thing. Nor where the scan has nothing
    hidden = ndimage.binary_dilation(thing | piped, iterations=2)
    if not above: hidden |= ndimage.distance_transform_edt(~known) * CELL > SURE
    return {'on': on, 'open': gone, 'tone': UNLOG(tone), 'toned': known, 'reach': reach, 'behind': hidden, 'thing': thing}


# ---------------------------------------------------------------- the photos
def frame_of(S, f):
    """Homography from a surface's (s, t) in metres to a photo's pixels, and the camera's place."""
    R, p = f['w2c'][:3, :3], f['w2c'][:3, 3]
    K = np.array([[f['K'][0], 0, f['K'][2]], [0, f['K'][1], f['K'][3]], [0, 0, 1]])
    return K @ np.stack([R @ S['u'], R @ S['v'], R @ S['o'] + p], 1)


def at_scale(H, step):
    """The same from pixel centres `step` metres apart."""
    return H @ np.array([[step, 0, step / 2], [0, step, step / 2], [0, 0, 1]])


ZS = 8


def sees(S, f, P, depths):
    """How well a photo sees each cell of a surface (0: not at all), as (corner, weights), or None. `depths`: the
    nearest scan in each square of the photo."""
    w, h = S['cells']
    eye = f['pos'] - S['o']
    front = eye @ S['n']
    if front < 0.1: return None
    H = at_scale(S['H'][f['n']], CELL)
    gx, gy = np.meshgrid(np.arange(w), np.arange(h))
    z = H[2, 0] * gx + H[2, 1] * gy + H[2, 2]
    ok = z > 0.12
    zz = np.where(ok, z, 1)
    x, y = (H[0, 0] * gx + H[0, 1] * gy + H[0, 2]) / zz, (H[1, 0] * gx + H[1, 1] * gy + H[1, 2]) / zz
    edge = np.minimum(np.minimum(x, f['w'] - 1 - x) / f['w'], np.minimum(y, f['h'] - 1 - y) / f['h'])
    ok &= (edge > 0.012) & S['inside'] & ~S['open'] & ~S['behind']
    if ok.sum() < 60: return None
    ys, xs = np.where(ok.any(1))[0], np.where(ok.any(0))[0]
    cut = np.s_[ys[0]:ys[-1] + 1, xs[0]:xs[-1] + 1]
    ok, x, y, z, edge = ok[cut], x[cut], y[cut], z[cut], edge[cut]
    r = np.hypot(np.hypot((gx[cut] + .5) * CELL - eye @ S['u'], (gy[cut] + .5) * CELL - eye @ S['v']), front)
    cos = front / r
    # nothing nearer: the scan's own bits of this surface may lie ON off it, more along a slanting look, and in one
    # square of the photo the surface itself comes nearer than at the spot asked
    slant = (np.abs(H[2, 0]) + np.abs(H[2, 1])) / CELL * 1.5 * ZS * z / f['K'][0] / np.maximum(cos, 0.15)
    ok &= depths[np.clip(y / ZS, 0, depths.shape[0] - 1).astype(int), np.clip(x / ZS, 0, depths.shape[1] - 1).astype(int)] > z - (ON + 0.02) / np.maximum(cos, 0.12) - slant
    ok &= cos > 0.12
    ok = ndimage.binary_erosion(np.pad(ok, 1), iterations=2)[1:-1, 1:-1]
    if ok.sum() < 60: return None
    # (near what stands between, the scan's outline of it is not to be trusted: rather a photo that sees past it)
    clear = np.clip(ndimage.distance_transform_edt(np.pad(ok, 1, constant_values=False))[1:-1, 1:-1] * CELL / 0.12, 0.1, 1)
    weight = np.where(ok, f['K'][0] / r * cos ** 1.5 * np.clip(edge * 7, 0.08, 1) * clear, 0).astype(np.float32)
    return (ys[0], xs[0]), weight


def read_photo(scan, f):
    im = cv2.imread(str(scan / f['file']))
    if im is None: return None
    return im if im.shape[1] == round(f['w']) else cv2.resize(im, (round(f['w']), round(f['h'])), interpolation=cv2.INTER_AREA)


LOG = lambda c: np.log(np.clip(c, 0, 1) + FLOOR_LOG)
UNLOG = lambda v: np.clip(np.exp(v) - FLOOR_LOG, 0, 1)


def spread_in(value, known):
    """`value` (h, w, c) where known, carried smoothly into the rest."""
    if known.all() or not known.any(): return value
    levels = [(value * known[..., None], known.astype(np.float32))]
    while min(levels[-1][1].shape) > 1:
        c, k = levels[-1]
        c, k = (np.pad(a, [(0, a.shape[0] % 2), (0, a.shape[1] % 2)] + [(0, 0)] * (a.ndim - 2)) for a in (c, k))
        four = lambda a: a[::2, ::2] + a[1::2, ::2] + a[::2, 1::2] + a[1::2, 1::2]
        levels.append((four(c), four(k)))
    c, k = levels[-1]
    out = np.where(k[..., None] > 0, c / np.maximum(k, 1e-9)[..., None], c.sum((0, 1)) / max(k.sum(), 1e-9)).astype(np.float32)
    for c, k in levels[-2::-1]:
        up = cv2.resize(out, (c.shape[1], c.shape[0]), interpolation=cv2.INTER_LINEAR).reshape(c.shape)
        share = np.minimum(k, 1)[..., None]
        out = c / np.maximum(k, 1e-9)[..., None] * share + up * (1 - share)
    return out.astype(np.float32)


def median_of(values, weights):
    """Weighted median over the first axis: values (n, m, 3), weights (n, m)."""
    order = np.argsort(values, 0)
    w = np.take_along_axis(np.broadcast_to(weights[..., None], values.shape), order, 0)
    up = np.cumsum(w, 0)
    at = (up < up[-1:] / 2).sum(0)[None]
    return np.take_along_axis(np.take_along_axis(values, order, 0), np.minimum(at, len(values) - 1), 0)[0]


def agree(S, views):
    """The photos' gains, and the tone they agree on per cell. `views`: [{ at, weight, log }]; adds `gain` and `odd`
    (how far each is off that tone, a cell)."""
    w, h = S['cells']
    tone = np.zeros((h, w, 3), np.float32)
    own = LOG(S['tone'])
    known = S['toned']
    for v in views: v['gain'] = np.zeros(3, np.float32)
    S['many'], S['differ'] = np.zeros((h, w), np.float32), np.zeros((h, w), np.float32)
    def window(v):
        (y, x), (a, b) = v['at'], v['weight'].shape
        return np.s_[y:y + a, x:x + b]
    # (a photo is lighter or darker as a whole, but of hardly another hue: brown wood does not become a green wall)
    def fair(gain):
        lit = gain.mean()
        return (np.clip(lit, -1.6, 1.6) + np.clip(gain - lit, -HUES, HUES)).astype(np.float32)
    # the first word is the scan's own tone, which stands for the whole room's: a photo starts at its gain there. What it
    # shows quite otherwise than the scan does there stood before the surface, and the scan missed it (a mirror's glass)
    calm = cv2.GaussianBlur(spread_in(own, known), (0, 0), 0.06 / CELL)
    for v in views:
        here, k = calm[window(v)], (v['weight'] > 0) & known[window(v)]
        if k.sum() <= 40: continue
        for _ in range(3):
            v['gain'] = fair(np.median(here[k] - v['log'][k], 0))
            off = cv2.GaussianBlur(np.where(v['weight'][..., None] > 0, v['log'] + v['gain'] - here, 0), (0, 0), 0.05 / CELL)
            lit = off.mean(-1)
            wrong = known[window(v)] & ((np.abs(off - lit[..., None]).max(-1) > 0.2) | (np.abs(lit) > 0.6))
            if not (k & ~wrong).any(): break
            k = k & ~wrong
        v['weight'] = np.where(ndimage.binary_dilation(ndimage.binary_opening(wrong), iterations=2), 0, v['weight'])
    views[:] = [v for v in views if (v['weight'] > 0).sum() > 40]
    if not views: return own, known
    # (and keeps a small say all along: over a chain of photos, each next to the last, the gains would drift)
    total = np.zeros((h, w), np.float32)
    for v in views: total[window(v)] += v['weight']
    anchor = np.where(known, 0.15 * np.maximum(total, np.median(total[total > 0]) if (total > 0).any() else 1), 0)[..., None].astype(np.float32)
    for turn in range(14):
        up, down = own * anchor, anchor.copy()
        for v in views:
            here = v['log'] + v['gain']
            k = v['weight'][..., None]
            if turn: k = k / (1 + (np.abs(here - tone[window(v)]).max(-1, keepdims=True) / 0.12) ** 2)
            up[window(v)] += here * k; down[window(v)] += k
        tone = up / np.maximum(down, 1e-9)
        drift = []
        for v in views:
            k = v['weight'] > 0
            step = np.median((tone[window(v)] - v['log'])[k], 0) - v['gain']
            v['gain'] = fair(v['gain'] + step)
            drift.append(step)
    # what most photos show at each cell, bands of rows at a time
    seen = total > 0
    out = tone.copy()
    rows = 24
    for y in range(0, h, rows):
        band = [v for v in views if v['at'][0] < y + rows and v['at'][0] + v['weight'].shape[0] > y]
        if len(band) < 3: continue
        val, wei = np.zeros((len(band), min(rows, h - y), w, 3), np.float32), np.zeros((len(band), min(rows, h - y), w), np.float32)
        for n, v in enumerate(band):
            (a, b), (vh, vw) = v['at'], v['weight'].shape
            y0, y1 = max(a, y), min(a + vh, y + val.shape[1])
            val[n, y0 - y:y1 - y, b:b + vw] = (v['log'] + v['gain'])[y0 - a:y1 - a]
            wei[n, y0 - y:y1 - y, b:b + vw] = v['weight'][y0 - a:y1 - a]
        many = (wei > 0).sum(0) > 2
        if many.any(): out[y:y + rows][many] = median_of(val[:, many], wei[:, many])
    # how far they differ there
    many, differ = np.zeros((h, w), np.float32), np.zeros((h, w), np.float32)
    for v in views:
        k = v['weight'] > 0
        many[window(v)] += k; differ[window(v)] += np.where(k, np.minimum(np.abs(v['log'] + v['gain'] - out[window(v)]).max(-1), 0.6), 0)
    S['many'], S['differ'] = many, differ / np.maximum(many, 1)
    # as bright as the app shows the scan there
    k = seen & known
    if k.sum() > 100: out += np.median((own - out)[k], 0)
    shift = np.median((own - tone)[k], 0) if k.sum() > 100 else 0
    for v in views: v['gain'] = v['gain'] + shift
    return out, seen


def own_picture(S, X, N, colour):
    """The surface as the scan shows it, straight on: (picture, known), of points all over the scan."""
    W, H = S['pixels']
    close = np.abs(X @ S['n'].astype(X.dtype) - S['o'] @ S['n']) < SWELL
    X, N, colour = X[close], N[close], colour[close]
    q = X - S['o']; x, y = np.floor(q @ S['u'] / S['px']).astype(int), np.floor(q @ S['v'] / S['px']).astype(int)
    d = q @ S['n']
    m = (d > -SWELL) & (d < SWELL) & (N @ S['n'] > 0.85) & (x >= 0) & (y >= 0) & (x < W) & (y < H) & np.isfinite(colour[:, 0])
    step = CELL / S['px']
    m[m] = d[m] < S['reach'][np.minimum(y[m] / step, S['cells'][1] - 1).astype(int), np.minimum(x[m] / step, S['cells'][0] - 1).astype(int)]
    at = y[m] * W + x[m]
    many = np.bincount(at, minlength=W * H).astype(np.float32)
    total = np.stack([np.bincount(at, colour[m, c], W * H) for c in range(3)], -1).reshape(H, W, 3).astype(np.float32)
    many = many.reshape(H, W)
    # (a pixel no point fell on takes its neighbours')
    near = cv2.GaussianBlur(many, (0, 0), 0.8)
    out = np.where(many[..., None] > 0, total / np.maximum(many, 1)[..., None], cv2.GaussianBlur(total, (0, 0), 0.8) / np.maximum(near, 1e-6)[..., None])
    has = near > 0.05
    # (not in a thing's edge, nor at the surface's own, nor where the scan ends: there it is frayed)
    grow = lambda a: cv2.resize(a.astype(np.uint8), (W, H), interpolation=cv2.INTER_NEAREST) > 0
    frayed = ~(S['toned'] | S['open'] | S['photos']) | ~S['inside']
    away = ndimage.distance_transform_edt(~np.pad(frayed, 1, constant_values=True))[1:-1, 1:-1]
    return LOG(out), has & grow(away > 2.5)


def wall_in(S, walls, tone, seen):
    """Which cells at the ceiling's ends show the wall under them: its colours, and not the ceiling's a little farther in."""
    w, h = S['cells']
    deep = ndimage.distance_transform_edt(np.pad(S['inside'], 1))[1:-1, 1:-1] * CELL
    core = seen & (deep > RIM) & (deep < RIM + 0.15)
    out = np.zeros((h, w), bool)
    if not core.any(): return out
    calm = cv2.GaussianBlur(spread_in(tone, seen & (deep > RIM)), (0, 0), 0.06 / CELL)
    own = calm[tuple(ndimage.distance_transform_edt(~core, return_distances=False, return_indices=True))]
    ys, xs = np.where(seen & (deep <= RIM))
    X = S['o'] + (xs[:, None] + 0.5) * CELL * S['u'] + (ys[:, None] + 0.5) * CELL * S['v'] + 0.12 * S['n']
    for O in walls:
        q = X - O['o']; near = np.abs(q @ O['n']) < RIM + 0.05
        x, y = np.floor(q @ O['u'] / CELL).astype(int), np.floor(q @ O['v'] / CELL).astype(int)
        m = near & (x >= 0) & (y >= 0) & (x < O['cells'][0]) & (y < O['cells'][1])
        if not m.any() or not O['toned'].any(): continue
        theirs = cv2.GaussianBlur(spread_in(LOG(O['tone']), O['toned']), (0, 0), 0.04 / CELL)[y[m], x[m]]
        here = tone[ys[m], xs[m]]
        off = np.abs(here - own[ys[m], xs[m]]).mean(-1)
        out[ys[m], xs[m]] |= (off > 0.35) & (np.abs(here - theirs).mean(-1) < off)
    # (no lone specks: a strip, though it may be a cell or two wide)
    out = ndimage.binary_closing(np.pad(out, 3), iterations=2)[3:-3, 3:-3]
    label, n = ndimage.label(out)
    if n: out &= np.append(False, ndimage.sum(out, label, range(1, n + 1)) > 0.01 / CELL ** 2)[label]
    return ndimage.binary_dilation(out, iterations=2)


def picture(S, scan, frames, views, extra, dense, walls):
    """The surface's picture (h, w, 3 in 0..1), and which of its pixels a photo showed."""
    tone, seen = agree(S, views)
    w, h = S['cells']
    soft = lambda a, sigma: cv2.GaussianBlur(a, (0, 0), sigma / CELL, borderType=cv2.BORDER_REPLICATE)
    # behind a piece, where the photos do not agree, they show the piece, a mirror's glass say: neither they nor the scan
    # are asked
    differ = soft(S['differ'], 0.06)
    before = extra['piece'] if extra is not None else seen & False
    doubt = ndimage.binary_opening(seen & before & (differ > 0.2), iterations=2)
    # (and there a line or a spot, a fan's rim say, is the piece's and not the wall's: the scan's outline of it is rough)
    smooth = spread_in(tone, seen)
    round_ = ndimage.binary_dilation(before, iterations=4)
    doubt |= round_ & seen & (np.abs(smooth - soft(smooth, 0.15)).max(-1) > 0.25)
    doubt = ndimage.binary_dilation(doubt, iterations=4, mask=round_)
    S['toned'] = S['toned'] & ~(doubt & before)
    if S['name'] == 'ceiling':
        stray = wall_in(S, walls, tone, seen)
        S['toned'] = S['toned'] & ~stray; doubt |= stray
        if os.environ.get('FLAT_DEBUG'): print('wall seen in the ceiling', round(float(stray.sum() * CELL ** 2), 2), 'm2')
    seen = seen & ~doubt
    # behind a thing the scan may have the surface in the thing's own colours, a cupboard's wood say: what is of quite
    # another hue than the surface round it tells nothing of it
    hue = lambda a: a - a.mean(-1, keepdims=True)
    own = LOG(S['tone'])
    sure = ndimage.binary_opening(seen, iterations=3) | (S['toned'] & ~S['behind'])
    round_hue = hue(soft(spread_in(np.where(seen[..., None], tone, own), sure), 0.1)) if sure.any() else None
    if round_hue is not None:
        stain = S['toned'] & S['behind'] & ~seen & (np.abs(hue(own) - round_hue).max(-1) > STAIN[0])
        S['toned'] = S['toned'] & ~ndimage.binary_dilation(stain, iterations=2, mask=S['behind'] & ~seen)
        if os.environ.get('FLAT_DEBUG'): print(S['name'], 'in the colours of what stood before it', round(float(stain.sum() * CELL ** 2), 2), 'm2')
    for v in views:
        (y, x), (a, b) = v['at'], v['weight'].shape
        v['weight'] = np.where(doubt[y:y + a, x:x + b], 0, v['weight'])
    # who shows each cell: the photo that sees it best and agrees with the rest, in large pieces
    best, label = np.full((h, w), 0.0, np.float32), np.full((h, w), -1, np.int32)
    for n, v in enumerate(views):
        (y, x), (a, b) = v['at'], v['weight'].shape
        here = np.s_[y:y + a, x:x + b]
        off = np.abs(soft(np.where(v['weight'][..., None] > 0, v['log'] + v['gain'] - tone[here], 0), 0.05)).max(-1)
        score = v['weight'] / (1 + (off / 0.10) ** 2)
        score = np.where(v['weight'] > 0, soft(score, 0.08) / np.maximum(soft((v['weight'] > 0).astype(np.float32), 0.08), 0.3), 0)
        more = score > best[here]
        best[here][more] = score[more]; label[here][more] = n
    label[~ndimage.binary_opening(label >= 0, iterations=3)] = -1   # (no slivers)
    W, H = S['pixels']
    px = S['px']
    fine = cv2.resize(label.astype(np.float32), (W, H), interpolation=cv2.INTER_NEAREST).astype(np.int32)
    gx, gy = np.zeros((H, W, 3), np.float32), np.zeros((H, W, 3), np.float32)
    def lay(n):
        v = views[n]
        m = fine == n
        if not m.any(): return
        ys, xs = np.where(m.any(1))[0], np.where(m.any(0))[0]
        y0, y1, x0, x1 = ys[0], min(H, ys[-1] + 2), xs[0], min(W, xs[-1] + 2)
        f = frames[v['n']]
        im = read_photo(scan, f)
        Hm = at_scale(S['H'][f['n']], px) @ np.array([[1, 0, x0], [0, 1, y0], [0, 0, 1.]])
        # (a photo much finer than the picture is made smaller first: no shimmer of what lies between its pixels)
        mid = Hm @ [(x1 - x0) / 2, (y1 - y0) / 2, 1]
        step = f['K'][0] / mid[2] * px * (mid[2] and 1)
        while step > 1.7:
            im = cv2.pyrDown(im); Hm = np.diag([im.shape[1] / f['w'], im.shape[0] / f['h'], 1]) @ at_scale(S['H'][f['n']], px) @ np.array([[1, 0, x0], [0, 1, y0], [0, 0, 1.]])
            step /= 2
        flat = LOG(cv2.warpPerspective(im, Hm, (x1 - x0, y1 - y0), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_REPLICATE)[..., ::-1].astype(np.float32) / 255)
        can = cv2.resize((v['weight'] > 0).astype(np.uint8), None, fx=CELL / px, fy=CELL / px, interpolation=cv2.INTER_NEAREST)
        shown = np.zeros((y1 - y0, x1 - x0), bool)
        oy, ox = round(v['at'][0] * CELL / px) - y0, round(v['at'][1] * CELL / px) - x0
        a0, a1, b0, b1 = max(0, oy), min(shown.shape[0], oy + can.shape[0]), max(0, ox), min(shown.shape[1], ox + can.shape[1])
        shown[a0:a1, b0:b1] = can[a0 - oy:a1 - oy, b0 - ox:b1 - ox] > 0
        own = m[y0:y1, x0:x1]
        k = own[:, :-1] & shown[:, 1:]
        gx[y0:y1, x0:x1 - 1][k] = (flat[:, 1:] - flat[:, :-1])[k]
        k = own[:-1] & shown[1:]
        gy[y0:y1 - 1, x0:x1][k] = (flat[1:] - flat[:-1])[k]
    with ThreadPoolExecutor(CORES) as pool: list(pool.map(lay, np.unique(label[label >= 0])))
    # what no photo showed, the scan may
    S['photos'] = label >= 0
    mine, has = own_picture(S, *dense)
    k = (fine[:, :-1] < 0) & has[:, :-1] & has[:, 1:]
    gx[:, :-1][k] = (mine[:, 1:] - mine[:, :-1])[k]
    k = (fine[:-1] < 0) & has[:-1] & has[1:]
    gy[:-1][k] = (mine[1:] - mine[:-1])[k]
    # (where what is known ends, its detail dies away: a cable cut off there would leave a bright or dark spot)
    ends = ndimage.distance_transform_edt(np.pad(cv2.resize((S['photos'] | S['toned']).astype(np.uint8), (W, H), interpolation=cv2.INTER_NEAREST) > 0, 1, constant_values=True))[1:-1, 1:-1] * px
    fade = np.clip(ends / 0.05, 0, 1)[..., None].astype(np.float32) ** 2
    gx *= fade; gy *= fade
    # the broad tone: what the photos agree on, and in what none saw the patches' or what is round it
    S['label'] = label
    known = seen & (label >= 0)
    also = S['toned'] & ~known
    rim = ndimage.binary_dilation(also, iterations=6) & known & S['toned']
    # (its exposure is not the photos': it joins them as it does at its nearest edge to them)
    if rim.any():
        near = ndimage.distance_transform_edt(~rim, return_distances=False, return_indices=True)
        step = np.where(rim[..., None], tone - LOG(S['tone']), 0)
        step = soft(step, 0.1) / np.maximum(soft(rim.astype(np.float32), 0.1), 0.05)[..., None]
        step = soft(step[tuple(near)], 0.1)
    else: step = 0
    tone = np.where(also[..., None], LOG(S['tone']) + step, tone); known = known | also
    if extra is not None:
        also = extra['known'] & ~known
        rim = ndimage.binary_dilation(also, iterations=6) & known & extra['known']
        off = np.median((tone - extra['log'])[rim], 0) if rim.sum() > 20 else 0
        patch = extra['log'] + off
        if round_hue is not None: patch = patch - hue(patch) + round_hue + np.clip(hue(patch) - round_hue, -STAIN[1], STAIN[1])
        tone = np.where(also[..., None], patch, tone); known = known | also
    # (a surface nothing tells about gets no picture: what the scan has of it stays)
    if known.sum() * CELL ** 2 < BARE: S['open'] = np.ones_like(S['open'])
    base = cv2.resize(soft(spread_in(tone, known), 0.03), (W, H), interpolation=cv2.INTER_LINEAR)
    # (lambda - laplacian) u = lambda base - div g
    lam = (px / 0.12) ** 2
    div = gx.copy(); div[:, 1:] -= gx[:, :-1]
    div += gy; div[1:] -= gy[:-1]
    ky = 2 - 2 * np.cos(np.pi * np.arange(H) / H); kx = 2 - 2 * np.cos(np.pi * np.arange(W) / W)
    under = lam + ky[:, None] + kx[None]
    out = np.stack([fft.idctn(fft.dctn(lam * base[..., c] - div[..., c], norm='ortho', workers=CORES) / under, norm='ortho', workers=CORES) for c in range(3)], -1)
    if S['name'] == 'ceiling': out = without_glare(out.astype(np.float32), fine >= 0, px)
    return UNLOG(out).astype(np.float32), (fine >= 0) | has


def without_glare(tone, seen, px):
    """A ceiling's colour where a lamp shines into the lens is the lens's (a blue glow, a green spot), not the ceiling's:
    what is lighter than the ceiling round it, in another hue, takes the ceiling's hue. Its light stays."""
    small = cv2.resize(tone, None, fx=px / CELL, fy=px / CELL, interpolation=cv2.INTER_AREA)
    known = cv2.resize(seen.astype(np.float32), small.shape[1::-1], interpolation=cv2.INTER_AREA) > 0.5
    if not known.any(): return tone
    light = small.mean(-1)
    hue = small - light[..., None]
    usual = np.median(hue[known], 0)
    # the ceiling's own hue, which may change slowly from one end of the room to the other
    far = np.abs(hue - usual).max(-1)
    sure = known & (light < np.log(0.9)) & (far < max(0.05, float(np.percentile(far[known], 60))))
    wide = lambda a, m: cv2.GaussianBlur(a * (m[..., None] if a.ndim > 2 else m), (0, 0), 0.4 / CELL) / np.maximum(cv2.GaussianBlur(m, (0, 0), 0.4 / CELL), 1e-4)[..., None if a.ndim > 2 else slice(None)]
    own = wide(hue, sure.astype(np.float32))
    share = np.clip(cv2.GaussianBlur(sure.astype(np.float32), (0, 0), 0.4 / CELL) / 0.05, 0, 1)[..., None]
    own = own * share + usual * (1 - share)
    round_ = wide(light, known.astype(np.float32))
    soft = cv2.GaussianBlur(small, (0, 0), 0.04 / CELL)
    off = soft - soft.mean(-1, keepdims=True) - own
    lighter = np.clip((soft.mean(-1) - round_ + 0.12) / 0.12, 0, 1)
    odd = np.clip((np.abs(off).max(-1) - 0.015) / 0.03, 0, 1)
    fix = -off * cv2.GaussianBlur((lighter * odd).astype(np.float32), (0, 0), 0.03 / CELL)[..., None]
    return tone + cv2.resize(fix.astype(np.float32), tone.shape[1::-1], interpolation=cv2.INTER_LINEAR)


# ---------------------------------------------------------------- the hole patches, laid on a surface
def patches_on(S, glb):
    """What the hole patches show on a surface, a cell each: { log, known }, or None."""
    w, h = S['cells']
    name = S['name']
    total, count, piece = np.zeros((h * w, 3)), np.zeros(h * w), np.zeros(h * w)
    for node, pos, uv, idx, im in glb:
        if node.split('__')[1 if node.startswith('hole') else 2:][:1] != [name] or im is None: continue
        t = idx.reshape(-1, 3)
        g = np.random.default_rng(1)
        area = 0.5 * np.linalg.norm(np.cross(pos[t[:, 1]] - pos[t[:, 0]], pos[t[:, 2]] - pos[t[:, 0]]), axis=1)
        rep = np.repeat(np.arange(len(t)), np.clip(np.ceil(area / 0.008 ** 2), 1, 2000).astype(int))
        a, b = np.sqrt(g.random(len(rep))), g.random(len(rep))
        k = np.stack([1 - a, a * (1 - b), a * b], 1)
        X = sum(k[:, c, None] * pos[t[rep, c]] for c in range(3)) - S['o']
        q = sum(k[:, c, None] * uv[t[rep, c]] for c in range(3))
        s, r = (X @ S['u'] / CELL).astype(int), (X @ S['v'] / CELL).astype(int)
        m = (s >= 0) & (r >= 0) & (s < w) & (r < h)
        col = im[np.clip((q[m, 1] * im.shape[0]).astype(int), 0, im.shape[0] - 1), np.clip((q[m, 0] * im.shape[1]).astype(int), 0, im.shape[1] - 1)]
        cell = r[m] * w + s[m]
        for c in range(3): total[:, c] += np.bincount(cell, col[:, c] / 255.0, w * h)
        count += np.bincount(cell, minlength=w * h)
        if node.startswith('piece'): piece += np.bincount(cell, minlength=w * h)
    if not count.any(): return None
    return {'log': LOG((total / np.maximum(count, 1)[:, None]).reshape(h, w, 3).astype(np.float32)), 'known': (count > 0).reshape(h, w), 'piece': (piece > 0).reshape(h, w)}


def read_glb(path):
    raw = path.read_bytes()
    n = struct.unpack('<I', raw[12:16])[0]
    g = json.loads(raw[20:20 + n]); body = raw[28 + n:]
    kind = {5120: 'i1', 5121: 'u1', 5122: '<i2', 5123: '<u2', 5125: '<u4', 5126: '<f4'}
    wide = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}
    def read(i):
        a = g['accessors'][i]; v = g['bufferViews'][a['bufferView']]
        x = np.frombuffer(body, kind[a['componentType']], a['count'] * wide[a['type']], v.get('byteOffset', 0) + a.get('byteOffset', 0))
        return x.reshape(a['count'], -1) if wide[a['type']] > 1 else x
    pictures = {}
    def shown(i):
        if i not in pictures:
            v = g['bufferViews'][g['images'][i]['bufferView']]
            pictures[i] = cv2.imdecode(np.frombuffer(body, np.uint8, v['byteLength'], v.get('byteOffset', 0)), cv2.IMREAD_COLOR)[..., ::-1]
        return pictures[i]
    out = []
    ghosts = {tuple(t) for l in ((g['scenes'][0].get('extras') or {}).get('ghosts') or {}).values() for t in l}
    for node in g['nodes']:
        if 'mesh' not in node: continue
        for p in g['meshes'][node['mesh']]['primitives']:
            at = p['attributes']
            if 'TEXCOORD_0' not in at or 'material' not in p: continue
            tex = g['materials'][p['material']].get('pbrMetallicRoughness', {}).get('baseColorTexture')
            if tex is None: continue
            out.append((node['name'], read(at['POSITION']).astype(float), read(at['TEXCOORD_0']).astype(float), read(p['indices']).astype(np.int64), shown(g['textures'][tex['index']]['source'])))
    return out, ghosts


# ---------------------------------------------------------------- out
def write_glb(path, surfaces, atlas, mask, places, extras):
    H, W = atlas.shape[:2]
    blob = bytearray(); views, acc, meshes, nodes = [], [], [], []
    def put(b, target=None):
        while len(blob) % 4: blob.append(0)
        views.append({'buffer': 0, 'byteOffset': len(blob), 'byteLength': len(b), **({'target': target} if target else {})})
        blob.extend(b); return len(views) - 1
    def accessor(a, kind, ctype, target):
        acc.append({'bufferView': put(a.tobytes(), target), 'componentType': ctype, 'count': len(a), 'type': kind,
                    **({'min': a.min(0).tolist(), 'max': a.max(0).tolist()} if kind == 'VEC3' else {})})
        return len(acc) - 1
    for S, (x, y) in zip(surfaces, places):
        uv = np.stack([(x + S['at'][:, 0] / S['px']) / W, (y + S['at'][:, 1] / S['px']) / H], 1).astype(np.float32)
        idx = triangles_of(S['at'])
        n = np.cross(*(S['corners'][idx[0][k]] - S['corners'][idx[0][0]] for k in (1, 2)))
        if n @ S['n'] < 0: idx = [t[::-1] for t in idx]
        meshes.append({'primitives': [{'attributes': {'POSITION': accessor(S['corners'].astype(np.float32), 'VEC3', 5126, 34962), 'TEXCOORD_0': accessor(uv, 'VEC2', 5126, 34962)},
                                       'indices': accessor(np.array(idx, np.uint16).ravel(), 'SCALAR', 5123, 34963), 'material': 0}]})
        nodes.append({'name': f"sheet__{S['name']}", 'mesh': len(meshes) - 1})
    images = []
    for im, q in ((atlas, 88), (mask, 90)):
        b = io.BytesIO(); Image.fromarray(im).save(b, 'JPEG', quality=q, optimize=True)
        images.append({'mimeType': 'image/jpeg', 'bufferView': put(b.getvalue())})
    g = {'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': list(range(len(nodes))), 'extras': extras}], 'nodes': nodes, 'meshes': meshes, 'accessors': acc,
         'bufferViews': views, 'images': images, 'textures': [{'source': 0}, {'source': 1}],
         'materials': [{'pbrMetallicRoughness': {'baseColorTexture': {'index': 0}, 'metallicFactor': 0}, 'extensions': {'KHR_materials_unlit': {}}}],
         'extensionsUsed': ['KHR_materials_unlit']}
    while len(blob) % 4: blob.append(0)
    g['buffers'] = [{'byteLength': len(blob)}]
    j = json.dumps(g).encode(); j += b' ' * (-len(j) % 4)
    path.write_bytes(struct.pack('<4sII', b'glTF', 2, 28 + len(j) + len(blob)) + struct.pack('<I4s', len(j), b'JSON') + j + struct.pack('<I4s', len(blob), b'BIN\0') + bytes(blob))


def triangles_of(at):
    """A simple outline cut into triangles (ear by ear)."""
    left = list(range(len(at)))
    cross = lambda a, b, c: (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    if sum(at[i][0] * at[(i + 1) % len(at)][1] - at[(i + 1) % len(at)][0] * at[i][1] for i in left) < 0: left.reverse()
    out = []
    while len(left) > 3:
        for i in range(len(left)):
            a, b, c = left[i - 1], left[i], left[(i + 1) % len(left)]
            if cross(at[a], at[b], at[c]) <= 1e-9: continue
            if any(cross(at[a], at[b], at[p]) >= 0 and cross(at[b], at[c], at[p]) >= 0 and cross(at[c], at[a], at[p]) >= 0 for p in left if p not in (a, b, c)): continue
            out.append([a, b, c]); left.pop(i); break
        else: break
    out.append(left[:3])
    return out


def packed(sizes, gap):
    """Rows of pictures, one above the other: their corners, and the size of all."""
    wide = max(max(w for w, _ in sizes), int(np.sqrt(sum(w * h for w, h in sizes) * 1.15)))
    places, x, y, row = [None] * len(sizes), 0, 0, 0
    for i in sorted(range(len(sizes)), key=lambda i: -sizes[i][1]):
        w, h = sizes[i]
        if x + w > wide and x: x, y, row = 0, y + row + gap, 0
        places[i] = (x, y); x += w + gap; row = max(row, h)
    return places, wide, y + row


def rounded_corners(surfaces, P, N, colour, haunted):
    """The points where the scan rounds off a corner of two surfaces: no thing on either. But a pipe that runs along a
    corner, in quite another colour than both, is one: its points. Third, what lies farther off the corner than that and has
    the colour of one of the two: the scan's yet, but only in the way there."""
    off = np.stack([np.where((q := (P - S['o']) @ S['n']) > -0.05, np.maximum(q, 0), 9) for S in surfaces], 1)
    two = np.argpartition(off, 1, 1)[:, :2]; two.sort(1)
    both = np.take_along_axis(off, two, 1)
    near, before = both.sum(1) < CORNER, both.min(1) > 0.02
    wide = before & ~near & (both.sum(1) < ROUND)
    # one that stands out into the room is cut off aslant: a little before the one wall, behind the other. (What lies flat on
    # a wall there is a door's frame, unless it has the colour of the wall beside it)
    aslant = np.zeros(len(P), bool)
    walls = [S for S in surfaces if S['name'] != 'ceiling']
    for A in walls:
        for B in walls:
            edge = A['corners'][1]
            if A is B or np.linalg.norm(edge - B['corners'][0]) > 0.01 or (B['corners'][1] - edge) @ A['n'] > -OUTWARD[0]: continue
            ahead = np.maximum((P - edge) @ A['n'], (P - edge) @ B['n'])
            by = np.hypot(P[:, 0] - edge[0], P[:, 2] - edge[2])
            m = (by < OUTWARD[0]) & (ahead < OUTWARD[1]) & (ahead > -OUTWARD[0])
            slant = (N @ A['n']) * (N @ B['n']) > 0.04
            like = np.zeros(len(P), bool)
            for S in (A, B):
                wall = np.nonzero((np.abs((P - edge) @ S['n']) < ON) & (np.abs(N @ S['n']) > 0.7) & (by < 0.5) & np.isfinite(colour[:, 0]) & ~haunted)[0]
                k = np.nonzero(m & ~slant & (np.abs(N @ S['n']) > 0.5) & np.isfinite(colour[:, 0]))[0]
                for y in np.unique(np.floor(P[k, 1] / 0.25)):
                    beside, mine = wall[np.abs(P[wall, 1] - (y + 0.5) * 0.25) < 0.25], k[np.floor(P[k, 1] / 0.25) == y]
                    if len(beside) < 50: continue
                    d = LOG(colour[mine]) - np.median(LOG(colour[beside]), 0); light = d.mean(1)
                    like[mine] |= (np.abs(light) < 0.5) & (np.abs(d - light[:, None]).max(1) < 0.12)
            m &= slant | like
            aslant |= m
            if os.environ.get('FLAT_DEBUG'): print('a corner that stands out,', A['name'], B['name'], int(m.sum()), 'points aslant')
    pipes = np.zeros(len(P), bool)
    at = np.nonzero((near | wide) & before & np.isfinite(colour[:, 0]))[0]
    if not len(at): return near | aslant, pipes, wide, aslant
    other = np.ones(len(at), bool); like = np.zeros(len(at), bool)
    top = next((i for i, S in enumerate(surfaces) if S['name'] == 'ceiling'), -1)
    for i, S in enumerate(surfaces):
        w, h = np.ceil(S['size'] / CELL).astype(int)
        def cells(k):
            q = P[k] - S['o']; return np.clip(q @ S['v'] / CELL, 0, h - 1).astype(int) * w + np.clip(q @ S['u'] / CELL, 0, w - 1).astype(int)
        flat = np.nonzero((np.abs((P - S['o']) @ S['n']) < ON) & (np.abs(N @ S['n']) > 0.7) & np.isfinite(colour[:, 0]) & ~haunted & ~near)[0]
        c = cells(flat); many = np.bincount(c, minlength=w * h)
        tone = np.stack([np.bincount(c, LOG(colour[flat, k]), w * h) for k in range(3)], -1) / np.maximum(many, 1)[:, None]
        tone = cv2.GaussianBlur(spread_in(tone.reshape(h, w, 3).astype(np.float32), (many > 0).reshape(h, w)), (0, 0), 0.05 / CELL).reshape(-1, 3)
        k = (two[at] == i).any(1)
        d = LOG(colour[at[k]]) - tone[cells(at[k])]; light = d.mean(1)
        hue = np.abs(d - light[:, None]).max(1)
        # (under the ceiling what is but darker than both is a dark wall's shade there: a moulding is pale or of another hue)
        shade = (two[at[k]] == top).any(1) & (light < 0) & (hue < SHADE)
        other[k] &= ((np.abs(light) > 0.5) & ~shade) | (hue > 0.2)
        like[k] |= (np.abs(light) < 0.4) & (hue < 0.1)
    wide[at] &= like
    at, other = at[near[at]], other[near[at]]
    for a, b in np.unique(two[at], axis=0):
        k = (two[at] == (a, b)).all(1)
        along = P[at[k]] @ np.cross(surfaces[a]['n'], surfaces[b]['n'])
        bit = ((along - along.min()) / 0.1).astype(int); many = np.bincount(bit)
        pipe = ndimage.binary_opening(ndimage.binary_closing(np.pad(np.bincount(bit, other[k]) > 0.4 * np.maximum(many, 1), 4), iterations=3), iterations=4)[4:-4]
        pipe[:] = pipe.any()   # (it runs up all of the corner)
        if pipe.any(): print('along the corner of', surfaces[a]['name'], surfaces[b]['name'], round(pipe.sum() * 0.1, 1), 'm of something else')
        if not pipe.any(): continue
        # (thicker than what is rounded off, it stands out farther)
        all_ = np.nonzero((np.take_along_axis(off, two, 1).max(1) < PIPE_OUT) & (two == (a, b)).all(1))[0]; far = ((P[all_] @ np.cross(surfaces[a]['n'], surfaces[b]['n']) - along.min()) / 0.1).astype(int)
        pipes[all_[pipe[np.clip(far, 0, len(pipe) - 1)]]] = True
    return (near & ~pipes) | aslant, pipes & before, wide & ~pipes, aslant & ~pipes


def clear_aslant(surfaces, P, keep, aslant):
    """The same for the corners that are cut off aslant (rounded_corners): their walls' `reach` goes past them, with room to
    spare, but not to what else stands there."""
    if not aslant.any(): return
    for S in surfaces:
        if S['name'] == 'ceiling': continue
        w, h = S['cells']
        q = P - S['o']; d = q @ S['n']; x, y = np.floor(q @ S['u'] / CELL).astype(int), np.floor(q @ S['v'] / CELL).astype(int)
        m = (x >= 0) & (y >= 0) & (x < w) & (y < h) & (d > 0) & (d < OUTWARD[1])
        cell = y * w + x
        first = np.full(w * h, 9.0); k = m & keep & ~aslant; np.minimum.at(first, cell[k], d[k])
        last = np.zeros(w * h); k = m & aslant; np.maximum.at(last, cell[k], d[k] + 0.02)
        last = np.minimum(ndimage.maximum_filter(last.reshape(h, w), 5), first.reshape(h, w) - 0.01)
        S['reach'] = np.maximum(S['reach'], np.where(last > ON, last, 0)).astype(np.float32)
        keep[k] &= d[k] > S['reach'][y[k], x[k]]


def clear_specks(surfaces, P, keep, spacing, wide, voxel=0.03):
    """The scan's small bits that float by a surface, joined to nothing (and `wide`: rounded_corners), count as the surface: their cells' `reach` goes
    past them, and `keep` (what of the scan still stands before the surfaces) loses them."""
    at = np.nonzero(keep)[0]
    grid = np.floor((P[at] - P.min(0)) / voxel).astype(int)
    full = np.zeros(grid.max(0) + 1, bool); full[tuple(grid.T)] = True
    label, n = ndimage.label(full, np.ones((3, 3, 3)))
    label = label[tuple(grid.T)]
    size = np.bincount(label, minlength=n + 1) * spacing ** 2
    for S in surfaces:
        w, h = S['cells']; far = HANG if S['name'] == 'ceiling' else 0.3
        q = P[at] - S['o']; d = q @ S['n']; x, y = np.floor(q @ S['u'] / CELL).astype(int), np.floor(q @ S['v'] / CELL).astype(int)
        m = (x >= 0) & (y >= 0) & (x < w) & (y < h) & (d > 0) & (d < far)
        cell = y * w + x
        # (a switch or a carving is small too, but sits on the wall)
        nearest = np.full(n + 1, 9.0); np.minimum.at(nearest, label[m], d[m])
        small = (size < np.where(nearest > 0.08, *SPECK))[label] | wide[at]
        first = np.full(w * h, 9.0); k = m & ~small; np.minimum.at(first, cell[k], d[k])       # (the nearest real thing)
        last = np.zeros(w * h); k = m & small; k[k] = d[k] < first[cell[k]] - 0.02
        np.maximum.at(last, cell[k], d[k] + 0.02)
        last = np.minimum(ndimage.maximum_filter(last.reshape(h, w), 5), first.reshape(h, w) - 0.01)
        S['reach'] = np.maximum(S['reach'], np.where(last > ON, last, 0)).astype(np.float32)
        keep[at[k]] = False


def clear_shreds(surfaces, P, keep, colour):
    """Loose bits of a wall that the scan has a little before it, in the wall's own colours (old paint in a dark corner):
    they are the wall too, and the photos may tell what is there."""
    at = np.nonzero(keep)[0]
    for S in surfaces:
        if S['name'] == 'ceiling' or not S['toned'].any(): continue
        w, h = S['cells']
        q = P[at] - S['o']; d = q @ S['n']; x, y = np.floor(q @ S['u'] / CELL).astype(int), np.floor(q @ S['v'] / CELL).astype(int)
        m = np.nonzero((x >= 0) & (y >= 0) & (x < w) & (y < h) & (d > 0) & (d < NEAR))[0]
        cell, d = y[m] * w + x[m], d[m]
        label, n = ndimage.label(np.bincount(cell, minlength=w * h).reshape(h, w) > 0, np.ones((3, 3)))
        size = np.bincount(label.ravel(), minlength=n + 1) * CELL ** 2
        whose = label.ravel()[cell]
        tone = cv2.GaussianBlur(spread_in(LOG(S['tone']), S['toned']), (0, 0), 0.05 / CELL).reshape(-1, 3)
        off = LOG(colour[at[m]]) - tone[cell]; light = off.mean(1); hue = np.abs(off - light[:, None]).max(1)
        mine = np.zeros(n + 1, bool)
        for i in np.nonzero(size < SHRED[0])[0]:
            k = whose == i
            if not k.any() or np.percentile(d[k], 95) > SHRED[1]: continue
            k &= np.isfinite(light)
            if k.sum() < 8: continue
            # (what sits right on the wall, a switch say, must be more like it)
            mine[i] = abs(np.median(light[k])) < (0.65 if np.median(d[k]) > ON else 0.35) and np.median(hue[k]) < 0.12 and np.percentile(hue[k], 90) < 0.27
        k = mine[whose]
        if not k.any(): continue
        first = np.full(w * h, 9.0); np.minimum.at(first, cell[~k], d[~k])
        last = np.zeros(w * h); np.maximum.at(last, cell[k], d[k] + 0.02)
        last = np.minimum(ndimage.maximum_filter(last.reshape(h, w), 5), first.reshape(h, w) - 0.01)
        S['reach'] = np.maximum(S['reach'], np.where(last > ON, last, 0)).astype(np.float32)
        S['behind'] &= ~ndimage.binary_dilation(mine[label], iterations=3) | ndimage.binary_dilation((label > 0) & ~mine[label], iterations=2)
        keep[at[m[k]]] = False
        if os.environ.get('FLAT_DEBUG'): print(S['name'], 'loose bits of the wall', int(mine.sum()), round(float(size[mine].sum()), 2), 'm2')


def main():
    scan = Path(sys.argv[1]); cameras = json.loads(Path(sys.argv[2]).read_text()); room = json.loads(Path(sys.argv[3]).read_text())
    out = Path(sys.argv[4]) if len(sys.argv) > 4 else scan / 'holefill' / 'flat.glb'
    man, V, T, C = load_scan(scan)
    poly, high = np.array([[f['x'], f['z']] for f in room['frames']], float), float(room['height'])
    patches = scan / 'holefill' / 'patches.glb'
    glb, ghosts = read_glb(patches) if patches.exists() else ([], set())
    # (what the scan has of walls in the colours of a piece before them, a mirror's say, tells nothing of the wall)
    offset = np.array([k['vertexOffset'] for k in man['keyframes']])
    ghost = np.array([(c, *t) in ghosts for c, t in zip(C.tolist(), (T - offset[C][:, None]).tolist())], bool) if ghosts else np.zeros(len(T), bool)
    P, N, colour, own = points_on(scan, man, V, T, C)
    haunted = ghost[own]
    say(len(P), 'points')
    surfaces = surfaces_of(poly, high, P, N)
    missing = [S['name'] for S in surfaces if not is_there(S, P, N)]
    # (the others end where the outline has such a wall)
    if missing: surfaces = [S for S in surfaces_of(poly, high, P, N, missing) if S['name'] not in missing]
    if len(surfaces) < 2: sys.exit('no flat ceiling or wall where the room outline has one: the scan stays as it is')
    px = max(PX, np.sqrt(sum(S['size'].prod() for S in surfaces) / MOST))
    px = CELL / max(1, round(CELL / px)) if px < CELL else CELL
    keep = np.ones(len(P), bool)
    whose = np.full(len(P), -1)
    for i, S in enumerate(surfaces):
        q = P - S['o']; x, y = q @ S['u'], q @ S['v']
        m = (np.abs(q @ S['n']) < 0.06) & (np.abs(N @ S['n']) > 0.6) & (x > -0.05) & (y > -0.05) & (x < S['size'][0] + 0.05) & (y < S['size'][1] + 0.05)
        whose[m] = i
    whose[(P[:, 1] < 0.06) & (N[:, 1] > 0.6)] = len(surfaces)
    rounded, pipes, wide, aslant = rounded_corners(surfaces, P, N, colour, haunted)
    whose[pipes] = -1
    whose[(whose < 0) & rounded] = len(surfaces) + 1
    for i, S in enumerate(surfaces):
        S['cells'] = tuple(np.ceil(S['size'] / CELL).astype(int)); S['px'] = px
        S['pixels'] = tuple(int(round(c * CELL / px)) for c in S['cells'])
        S['inside'] = inside_of(S['at'], *S['cells'], CELL)
        # (what the surfaces before it have taken, a shred of the ceiling before a wall say, is no thing on this one)
        S.update(looks_like(S, P, N, colour, ((whose >= 0) & (whose != i)) | ~keep, haunted, pipes))
        # (what of the scan is the surface itself hides nothing of it)
        q = P - S['o']; d = q @ S['n']; x, y = np.floor(q @ S['u'] / CELL).astype(int), np.floor(q @ S['v'] / CELL).astype(int)
        m = (x >= 0) & (y >= 0) & (x < S['cells'][0]) & (y < S['cells'][1]) & (d > 0)
        keep[m] &= d[m] > S['reach'][y[m], x[m]]
        print(S['name'], S['size'].round(2), 'on', S['on'].mean().round(2), 'open', round(float(S['open'].sum() * CELL ** 2), 2), 'm2', 'n', S['n'].round(3).tolist())
    clear_aslant(surfaces, P, keep, aslant)
    clear_specks(surfaces, P, keep, 0.012, wide)
    clear_shreds(surfaces, P, keep, colour)
    solid = P[keep]
    offs = np.array(cameras['roomOffset'])
    frames = []
    for f in cameras['frames']:
        if not (scan / f['file']).exists(): continue
        c2w = np.array(f['c2w'], float); c2w[:3, 3] -= offs
        frames.append({**f, 'n': len(frames), 'pos': c2w[:3, 3], 'w2c': np.linalg.inv(c2w)})
    for S in surfaces: S['H'] = [frame_of(S, f) for f in frames]
    say(len(frames), 'photos,', 'pixel', px)

    def look(f):
        w, h = int(np.ceil(f['w'] / ZS)), int(np.ceil(f['h'] / ZS))
        X = solid @ f['w2c'][:3, :3].T + f['w2c'][:3, 3]
        X = X[X[:, 2] > 0.1]
        x, y = (f['K'][0] * X[:, 0] / X[:, 2] + f['K'][2]) / ZS, (f['K'][1] * X[:, 1] / X[:, 2] + f['K'][3]) / ZS
        m = (x >= 0) & (y >= 0) & (x < w) & (y < h)
        depths = np.full(w * h, 99.0)
        np.minimum.at(depths, y[m].astype(int) * w + x[m].astype(int), X[m, 2])
        depths = ndimage.minimum_filter(depths.reshape(h, w), 5)   # (thin edges, a fan's rim say, the scan misses)
        im, got = None, []
        for i, S in enumerate(surfaces):
            r = sees(S, f, solid, depths)
            if r is None: continue
            if im is None:
                im = read_photo(scan, f)
                small = cv2.resize(im, None, fx=0.25, fy=0.25, interpolation=cv2.INTER_AREA)
            at, weight = r
            Hm = np.diag([small.shape[1] / f['w'], small.shape[0] / f['h'], 1]) @ at_scale(S['H'][f['n']], CELL) @ np.array([[1, 0, at[1]], [0, 1, at[0]], [0, 0, 1.]])
            flat = cv2.warpPerspective(small, Hm, weight.shape[::-1], flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_REPLICATE)
            got.append((i, {'n': f['n'], 'at': at, 'weight': weight, 'log': LOG(flat[..., ::-1].astype(np.float32) / 255)}))
        return got
    with ThreadPoolExecutor(CORES) as pool: views = [v for got in pool.map(look, frames) for v in got]
    say(len(views), 'views')
    # (all of the scan that is on a surface, close enough for a point in every pixel)
    A = V[T, :3].reshape(-1, 3)
    near = np.zeros(len(A), bool)
    for S in surfaces: near |= np.abs((A - S['o']) @ S['n']) < SWELL
    k = near.reshape(-1, 3).any(1) & ~ghost
    dense = points_on(scan, man, V, T[k], C[k], px * 1.2)[:3]
    pictures = []
    for i, S in enumerate(surfaces):
        im, seen = picture(S, scan, frames, [v for n, v in views if n == i], patches_on(S, glb), dense, [O for O in surfaces if O['name'] != 'ceiling'])
        pictures.append(im)
        say(S['name'], 'seen', round(float(seen.mean()), 2))
        if os.environ.get('FLAT_DEBUG') == '2':
            show = lambda a: np.clip(a * 255, 0, 255).astype(np.uint8)
            big = lambda a: cv2.resize(a, None, fx=3, fy=3, interpolation=cv2.INTER_NEAREST)[::-1]
            tint = np.random.default_rng(3).integers(60, 255, (len(frames) + 1, 3)).astype(np.uint8)
            who = np.array([v['n'] for n, v in views if n == i] + [len(frames)])
            Image.fromarray(np.concatenate([big(show(cv2.resize(im, S['cells'], interpolation=cv2.INTER_AREA))), big(np.where((S['label'] < 0)[..., None], 0, tint[who[S['label']]])), big(np.stack([show(S['differ'] / 0.4), show(S['many'] / 20), show(S['on'] * 0.5 + S['behind'] * 0.5)], -1))])).save(out.with_suffix(f'.{S["name"]}.png'))
            np.savez_compressed(out.with_suffix(f'.{S["name"]}.npz'), label=who[S['label']])
    gap = 8
    places, W, H = packed([S['pixels'] for S in surfaces], gap)
    atlas = np.zeros((H, W, 3), np.uint8); mask = np.zeros((H, W), np.uint8); filled = np.zeros((H, W), bool)
    for S, (x, y), im in zip(surfaces, places, pictures):
        w, h = S['pixels']
        atlas[y:y + h, x:x + w] = np.round(im * 255); filled[y:y + h, x:x + w] = True
        shut = cv2.resize(cv2.GaussianBlur((~S['open']).astype(np.float32), (0, 0), 1.2), (w, h), interpolation=cv2.INTER_LINEAR)
        reach = cv2.resize(S['reach'], (w, h), interpolation=cv2.INTER_LINEAR)
        # (its edge is a straight cut at half way: the value falls steeply through SHUT there)
        mask[y:y + h, x:x + w] = np.round(np.clip((SHUT + reach / FAR * (255 - SHUT)) * np.clip((shut - 0.5) * 4 + 0.7, 0, 1), 0, 255))
    # (the gaps between take their neighbours' colours: no dark line at an edge)
    near = ndimage.distance_transform_edt(~filled, return_distances=False, return_indices=True)
    atlas, mask = atlas[tuple(near)], mask[tuple(near)]
    size = [W, H]
    extras = {'mask': 1, 'shut': SHUT / 255, 'far': FAR, 'corner': CORNER, 'planes': {S['name']: {'slot': room['frames'][int(S['name'][4:])]['slot'] if S['name'] != 'ceiling' else -1,
                                                'o': S['o'].round(5).tolist(), 'u': S['u'].round(6).tolist(), 'v': S['v'].round(6).tolist(), 'n': S['n'].round(6).tolist(),
                                                'size': S['size'].round(4).tolist(), 'at': [x / W, y / H], 'scale': [1 / px / W, 1 / px / H]} for S, (x, y) in zip(surfaces, places)}}
    out.parent.mkdir(parents=True, exist_ok=True)
    small = cv2.resize(mask, (W // 4, H // 4), interpolation=cv2.INTER_AREA)
    write_glb(out, surfaces, atlas, small, places, extras)
    if os.environ.get('FLAT_DEBUG'): Image.fromarray(atlas).save(out.with_suffix('.png')); Image.fromarray(mask).save(out.with_suffix('.mask.png'))
    say('written', out.stat().st_size, 'bytes', size)


if __name__ == '__main__':
    t0 = time.time()
    main()
