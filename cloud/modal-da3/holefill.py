"""Filled room surfaces for a finished cloud scan.

Each wall, the floor and the ceiling becomes one flat photo (2 px per cm) that the app shows just behind the scan, so
holes, and the spots a moved piece leaves, show the room instead of plain backing:

1. Real pixels first: the scan's own wall/floor/ceiling texture, plus every keyframe photo projected back onto the
   surface where that camera saw it directly (its depth matches and its view does not pass through a piece's box).
2. What no camera saw gets texture copied in large pieces from plain parts of the same surface (or the walls beside
   it), never from glare, edges or objects, over a colour field that continues the real colours at the hole's edge
   and round the wall corners.

Needs numpy and Pillow only (CPU). `python holefill.py ...` runs it on local files, see the bottom.
"""
from __future__ import annotations

import io
import os
import json
import struct

import numpy as np
from PIL import Image, ImageFilter

PX = 200  # pixels per metre
MARGIN = 0.06  # floor under a piece is filled this much wider than its box
WALL_BAND = 0.10  # scanned wall counts within this of the fitted wall
WALL_BAND_BEHIND = 0.04  # ... and behind a piece only this close (bits of the piece itself stay out)
CONTEXT_BAND = 0.25  # wider band, used only for the colour around holes
GLARE = 222  # in the scan's displayed tone (its knee tops out near 245)


# ---------- image helpers ----------

def _resize(a, w, h):
    return np.stack([np.asarray(Image.fromarray(a[..., k].astype("f4"), "F").resize((w, h), Image.BILINEAR)) for k in range(a.shape[2])], -1)


def push_pull(img, known):
    """Smooth colour field keeping the known pixels and spreading them, nearest first, into the rest."""
    levels = [(img * known[..., None], known.astype(float))]
    while max(levels[-1][1].shape) > 2:
        c, w = levels[-1]
        ph, pw = c.shape[0] % 2, c.shape[1] % 2
        c = np.pad(c, ((0, ph), (0, pw), (0, 0)))
        w = np.pad(w, ((0, ph), (0, pw)))
        h, W = c.shape[:2]
        levels.append((c.reshape(h // 2, 2, W // 2, 2, -1).sum((1, 3)), w.reshape(h // 2, 2, W // 2, 2).sum((1, 3))))
    c, w = levels[-1]
    mean = c.reshape(-1, c.shape[-1]).sum(0) / max(w.sum(), 1e-6)
    col = np.where((w > 0)[..., None], c / np.maximum(w, 1e-6)[..., None], mean)
    for c, w in reversed(levels[:-1]):
        up = _resize(col, c.shape[1] + c.shape[1] % 2, c.shape[0] + c.shape[0] % 2)[: c.shape[0], : c.shape[1]]
        own = c / np.maximum(w, 1e-6)[..., None]
        a = np.clip(w, 0, 1)[..., None]
        col = own * a + up * (1 - a)
    return col


def blur(a, f):
    h, w = a.shape[:2]
    return _resize(_resize(a, max(2, w // f), max(2, h // f)), w, h)


def _box_count(m, r):
    """How many set pixels are in the (2r+1)^2 square round each pixel (exact, any radius, fast)."""
    c = np.pad(m.astype(np.int32), ((r + 1, r), (r + 1, r))).cumsum(0).cumsum(1)
    k = 2 * r + 1
    return c[k:, k:] - c[:-k, k:] - c[k:, :-k] + c[:-k, :-k]


def erode(m, r):
    return _box_count(m, r) == (2 * r + 1) ** 2


def dilate(m, r):
    return _box_count(m, r) > 0


def shift_fill(tex, src, todo, rounds=20, passes=4):
    """Copy big shifted pieces of `tex` from `src` pixels into `todo` pixels: few, large seams. When the plain source
    is small next to the hole, later passes copy from what was already filled too, so big holes get texture all over."""
    out, left, src = tex.copy(), todo.copy(), src.copy()
    for _ in range(passes):
        out, done = _shift_pass(out, src, left, rounds)
        left &= ~done
        src |= done
        if left.sum() < 200:
            break
    out[left] = 0
    return out


def _fast_len(n):
    """Smallest 2^a 3^b 5^c >= n: FFT sizes numpy handles quickly."""
    best = 1 << (n - 1).bit_length()
    p5 = 1
    while p5 < best:
        p35 = p5
        while p35 < best:
            q = p35
            while q < n:
                q *= 2
            best = min(best, q)
            p35 *= 3
        p5 *= 5
    return best


def _shift_pass(tex, src, todo, rounds):
    H, W, _ = tex.shape
    out = tex.copy()
    left = todo.copy()
    sh = (_fast_len(2 * H), _fast_len(2 * W))
    Fk = np.fft.rfft2(src.astype(float), sh)
    dy = np.fft.fftfreq(sh[0], 1 / sh[0]).astype(int)[:, None]
    dx = np.fft.fftfreq(sh[1], 1 / sh[1]).astype(int)[None, :]
    near0 = (dy ** 2 + dx ** 2) < 40 ** 2
    for _ in range(rounds):
        if left.sum() < 200:
            break
        c = np.fft.irfft2(np.fft.rfft2(left.astype(float), sh) * np.conj(Fk), sh)
        c[near0] = 0
        k = np.unravel_index(np.argmax(c), c.shape)
        oy, ox = int(dy[k[0], 0]), int(dx[0, k[1]])
        ys, xs = np.where(left)
        sy, sx = ys - oy, xs - ox
        g = (sy >= 0) & (sy < H) & (sx >= 0) & (sx < W)
        g[g] &= src[sy[g], sx[g]]
        if g.sum() < 50:
            break
        out[ys[g], xs[g]] = tex[sy[g], sx[g]]
        left[ys[g], xs[g]] = False
    return out, todo & ~left


def colour_ok(img, known):
    """Known pixels fit to set the fill's colour: not strongly coloured things (clothes, a red cable, a green sheet)
    that a plain wall or floor does not have, nor their halo."""
    if known.sum() < 100:
        return known
    sat = img.max(-1) - img.min(-1)
    odd = sat > np.percentile(sat[known], 85) + 20
    # a tint the surface does not have (a green sheet's glow on a grey wall), even when faint
    chroma = img - img.mean(-1, keepdims=True)
    off = np.linalg.norm(chroma - np.median(chroma[known], 0), axis=-1)
    odd |= off > max(14.0, float(np.percentile(off[known], 92)))
    return known & ~dilate(odd & known, 10)


def texture_of(img):
    """Detail as a ratio to the local mean, so detail from a bright spot does not glare on a dark one."""
    return np.clip(img / (blur(img, 32) + 8.0), 0.6, 1.5) - 1.0


def plain_source(img, known, tex, glare_too=True):
    """Pixels plain enough to copy texture from: away from torn edges, glare and objects lying on the surface."""
    if known.sum() < 100:
        return np.zeros_like(known)
    lum = img.mean(-1)
    en = blur(np.abs(tex).mean(-1, keepdims=True), 8)[..., 0]
    sat = img.max(-1) - img.min(-1)
    far = np.abs(img - np.median(img[known], 0)).sum(-1)
    busy = dilate((en > np.percentile(en[known], 80)) | (img.min(-1) > GLARE) | (sat > np.percentile(sat[known], 88)) | (far > np.percentile(far[known], 85)), 12)
    src = erode(known, 8) & ~busy
    if glare_too:
        src &= ~dilate(img.min(-1) > GLARE, 30)
    return src


# ---------- mesh ----------

def scan_tone(col, gain):
    """The colour the app's scan shader shows: photo x per-vertex gain, with a soft knee above 0.85, so the filled
    surfaces meet the scan without a step in brightness."""
    lit = col / 255.0 * gain
    over = np.maximum(0.0, lit - 0.85)
    knee = 0.85 + 0.15 * (over / (0.15 + over))
    return np.clip(np.where(lit > 0.85, knee, lit), 0, 1) * 255.0


def load_mesh(mesh_bytes, manifest):
    """SCM1 v2 mesh: (vertex floats n x 11, triangles, raw keyframe per triangle or -1)."""
    _, _, nv, ni = struct.unpack("<4I", mesh_bytes[:16])
    V = np.frombuffer(mesh_bytes, "<f4", nv * 11, 16).reshape(nv, 11)
    I = np.frombuffer(mesh_bytes, "<u2", ni, 16 + nv * 44).astype(np.int64).copy()
    K = np.full(ni // 3, -1)
    for kf in manifest["keyframes"]:
        a, n = int(kf["indexOffset"]), int(kf["indexCount"])
        if n and I[a:a + n].max() < kf["vertexCount"]:
            I[a:a + n] += int(kf["vertexOffset"])
        raw = kf.get("rawKfIndex")
        if raw is not None and int(raw) >= 0 and "kf_" in str(kf.get("textureFile") or ""):
            K[a // 3:(a + n) // 3] = int(raw)
    return V, I.reshape(-1, 3), K


class Room:
    def __init__(self, mesh_bytes, manifest, photo, pieces, polygon, ceiling):
        """photo(k): path or file of raw keyframe k's JPEG; pieces as scan_pieces_cli.mjs writes them;
        polygon: [[x, z], ...] in mesh coordinates; ceiling: height in metres."""
        self.V, self.T, self.K = load_mesh(mesh_bytes, manifest)
        self.photo = photo
        self._photos = {}
        self.objects = pieces["objects"]
        self.piece_tris = [np.asarray(p, int) for p in pieces["pieces"]]
        self.poly = np.asarray(polygon, float)
        self.ceiling = float(ceiling)
        P = self.V[:, :3].astype(float)
        T = self.T
        self.P = P
        self.C = P[T].mean(1)
        N = np.cross(P[T[:, 1]] - P[T[:, 0]], P[T[:, 2]] - P[T[:, 0]])
        self.N = N / (np.linalg.norm(N, axis=1, keepdims=True) + 1e-12)
        piece = np.zeros(len(T), bool)
        under = np.zeros(len(T), bool)
        for g in pieces["pieces"]:
            piece[g] = True
        for g in pieces["under"]:
            under[g] = True
        self.shell = ~piece & ~under
        self.under = under
        p = self.poly
        area2 = sum(p[i, 0] * p[(i + 1) % len(p), 1] - p[(i + 1) % len(p), 0] * p[i, 1] for i in range(len(p)))
        self.inward = 1 if area2 > 0 else -1

    def image(self, k):
        if k not in self._photos:
            self._photos[k] = np.asarray(Image.open(self.photo(k)).convert("RGB"))
        return self._photos[k]

    # ----- 1a. the scan's own texture, flattened -----

    def unwrap(self, sel, to2d, w, h):
        V, T, K = self.V, self.T, self.K
        t = np.where(sel & (K >= 0))[0]
        U = to2d(self.P)
        x, y = U[:, 0] * PX, U[:, 1] * PX
        tt = T[t]
        a2 = np.abs((x[tt[:, 1]] - x[tt[:, 0]]) * (y[tt[:, 2]] - y[tt[:, 0]]) - (x[tt[:, 2]] - x[tt[:, 0]]) * (y[tt[:, 1]] - y[tt[:, 0]])) / 2
        n = np.clip(a2 * 8 + 8, 8, 80000).astype(int)
        ti = np.repeat(np.arange(len(t)), n)
        rng = np.random.default_rng(0)
        ra, rb = rng.random(len(ti)), rng.random(len(ti))
        f = ra + rb > 1
        ra[f], rb[f] = 1 - ra[f], 1 - rb[f]
        Wt = np.c_[1 - ra - rb, ra, rb]
        sx = (Wt * x[tt[ti]]).sum(1)
        sy = (Wt * y[tt[ti]]).sum(1)
        uv = (V[T[t[ti]]][:, :, 3:5] * Wt[:, :, None]).sum(1)
        gain = (V[T[t[ti]]][:, :, 8:11] * Wt[:, :, None]).sum(1)
        col = np.zeros((len(ti), 3))
        for k in np.unique(K[t[ti]]):
            m = K[t[ti]] == k
            im = self.image(int(k))
            col[m] = im[np.clip((uv[m, 1] * im.shape[0]).astype(int), 0, im.shape[0] - 1), np.clip((uv[m, 0] * im.shape[1]).astype(int), 0, im.shape[1] - 1)]
        col = scan_tone(col, gain)
        W_, H_ = max(1, int(w * PX)), max(1, int(h * PX))
        g = (sx >= 0) & (sx < W_) & (sy >= 0) & (sy < H_)
        pix = (H_ - 1 - sy[g].astype(int)) * W_ + sx[g].astype(int)
        acc = np.zeros((W_ * H_, 3))
        cnt = np.zeros(W_ * H_)
        np.add.at(acc, pix, col[g])
        np.add.at(cnt, pix, 1)
        return (acc / np.maximum(cnt, 1)[:, None]).reshape(H_, W_, 3), (cnt > 0).reshape(H_, W_)

    def surfaces(self):
        """Per wall, then floor and ceiling: dict with image, known, context, inside mask, 3D points of each pixel."""
        P, C, N, poly = self.P, self.C, self.N, self.poly
        out = []
        for i in range(len(poly)):
            a, b = poly[i], poly[(i + 1) % len(poly)]
            L = float(np.linalg.norm(b - a))
            d = (b - a) / max(L, 1e-9)
            n = np.array([-d[1], d[0]]) * self.inward
            dist = (C[:, 0] - a[0]) * n[0] + (C[:, 2] - a[1]) * n[1]
            along = (C[:, 0] - a[0]) * d[0] + (C[:, 2] - a[1]) * d[1]
            facing = (np.abs(N[:, 1]) < 0.5) & (np.abs(N[:, 0] * n[0] + N[:, 2] * n[1]) > 0.75) & (along > -0.05) & (along < L + 0.05)
            nearby = facing & (dist > -0.3) & (dist < 0.6)
            off = float(np.median(dist[nearby])) if nearby.any() else 0.0
            to2d = lambda Q, a=a, d=d: np.c_[(Q[:, 0] - a[0]) * d[0] + (Q[:, 2] - a[1]) * d[1], Q[:, 1]]
            sel = (self.shell & facing & (np.abs(dist - off) < WALL_BAND)) | (self.under & facing & (np.abs(dist - off) < WALL_BAND_BEHIND))
            img, known = self.unwrap(sel, to2d, L, self.ceiling)
            ctx, ctx_known = self.unwrap((self.shell | self.under) & facing & (np.abs(dist - off) < CONTEXT_BAND), to2d, L, self.ceiling)
            H_, W_ = known.shape
            gx, gy = np.meshgrid((np.arange(W_) + 0.5) / PX, (H_ - 1 - np.arange(H_) + 0.5) / PX)
            X = np.stack([a[0] + d[0] * gx + n[0] * off, gy, a[1] + d[1] * gx + n[1] * off], -1)
            out.append(dict(name=f"wall{i}", kind="wall", w=L, h=self.ceiling, img=img, known=known, ctx=ctx, ctx_known=ctx_known,
                            inside=np.ones_like(known), X=X, normal=np.array([n[0], 0.0, n[1]]),
                            meta=dict(a=a.tolist(), b=b.tolist(), offset=off, inward=self.inward)))

        mn, mx = poly.min(0), poly.max(0)
        w, h = float(mx[0] - mn[0]), float(mx[1] - mn[1])
        plan = lambda Q: np.c_[Q[:, 0] - mn[0], mx[1] - Q[:, 2]]
        Q2 = np.c_[poly[:, 0] - mn[0], mx[1] - poly[:, 1]]
        for name, sel, y, ny in (
            ("floor", (self.shell | self.under) & (C[:, 1] < 0.04) & (N[:, 1] > 0.9), 0.0, 1.0),
            ("ceiling", (C[:, 1] > self.ceiling - 0.15) & (N[:, 1] < -0.8), self.ceiling, -1.0),
        ):
            img, known = self.unwrap(sel, plan, w, h)
            H_, W_ = known.shape
            gx, gy = np.meshgrid((np.arange(W_) + 0.5) / PX, (H_ - 1 - np.arange(H_) + 0.5) / PX)
            inside = np.zeros(gx.shape, bool)
            for i in range(len(Q2)):
                (x1, y1), (x2, y2) = Q2[i], Q2[(i + 1) % len(Q2)]
                inside ^= ((y1 > gy) != (y2 > gy)) & (gx < (x2 - x1) * (gy - y1) / (y2 - y1 + 1e-12) + x1)
            known &= inside
            if name == "floor":
                # under every piece the floor is filled, whatever bits of the piece's feet were scanned there
                x, z = gx + mn[0], mx[1] - gy
                for o in self.objects:
                    c, s = np.cos(o["origin"]["rotation"]), np.sin(o["origin"]["rotation"])
                    dx_, dz_ = x - o["origin"]["x"], z - o["origin"]["z"]
                    known &= ~((np.abs(dx_ * c - dz_ * s) < o["dims"]["width"] / 2 + MARGIN) & (np.abs(dx_ * s + dz_ * c) < o["dims"]["depth"] / 2 + MARGIN))
            X = np.stack([gx + mn[0], np.full(gx.shape, y), mx[1] - gy], -1)
            out.append(dict(name=name, kind=name, w=w, h=h, img=img, known=known, ctx=None, ctx_known=None, inside=inside,
                            X=X, normal=np.array([0.0, ny, 0.0]),
                            meta=dict(min=mn.tolist(), max=mx.tolist(), polygon=poly.tolist())))
        return out

    # ----- 1b. keyframe photos projected back onto the surfaces -----

    def cameras(self):
        """Per keyframe a 3x4 projection to its photo's uv (fitted from the mesh's own uvs), w = depth in metres."""
        cams = {}
        for k in np.unique(self.K[self.K >= 0]):
            vi = np.unique(self.T[self.K == k])
            if len(vi) < 50:
                continue
            X = self.P[vi]
            uv = self.V[vi, 3:5].astype(float)
            mu = X.mean(0)
            s = np.sqrt(2) / np.linalg.norm(X - mu, axis=1).mean()
            Xn = np.c_[(X - mu) * s, np.ones(len(X))]
            A = np.zeros((2 * len(X), 12))
            A[0::2, 0:4] = Xn
            A[0::2, 8:12] = -uv[:, :1] * Xn
            A[1::2, 4:8] = Xn
            A[1::2, 8:12] = -uv[:, 1:2] * Xn
            M = np.linalg.svd(A, full_matrices=False)[2][-1].reshape(3, 4)
            Tn = np.eye(4)
            Tn[:3, :3] *= s
            Tn[:3, 3] = -mu * s
            M = M @ Tn
            if np.median(np.c_[X, np.ones(len(X))] @ M[2]) < 0:
                M = -M
            M /= np.linalg.norm(M[2, :3])
            centre = np.linalg.svd(M)[2][-1]
            cams[int(k)] = (M, centre[:3] / centre[3])
        return cams

    def project_photos(self, surfs, zw=270, zh=360):
        P, T = self.P, self.T
        cams = self.cameras()
        rng = np.random.default_rng(1)
        area = np.linalg.norm(np.cross(P[T[:, 1]] - P[T[:, 0]], P[T[:, 2]] - P[T[:, 0]]), axis=1) / 2
        ti = np.repeat(np.arange(len(T)), np.clip(area * 40000, 3, 400).astype(int))
        a, b = rng.random(len(ti)), rng.random(len(ti))
        f = a + b > 1
        a[f], b[f] = 1 - a[f], 1 - b[f]
        S = P[T[ti, 0]] * (1 - a - b)[:, None] + P[T[ti, 1]] * a[:, None] + P[T[ti, 2]] * b[:, None]
        zbuf = {}
        for k, (M, _) in cams.items():
            q = np.c_[S, np.ones(len(S))] @ M.T
            u, v, w = q[:, 0] / q[:, 2], q[:, 1] / q[:, 2], q[:, 2]
            g = (w > 0.05) & (u >= 0) & (u < 1) & (v >= 0) & (v < 1)
            z = np.full(zw * zh, np.inf)
            np.minimum.at(z, (v[g] * zh).astype(int) * zw + (u[g] * zw).astype(int), w[g])
            z = z.reshape(zh, zw)
            for _ in range(2):
                zp = np.pad(z, 1, constant_values=np.inf)
                z = np.where(np.isfinite(z), z, np.min([zp[1 + oy:1 + oy + zh, 1 + ox:1 + ox + zw] for oy in (-1, 0, 1) for ox in (-1, 0, 1)], 0))
            zbuf[k] = z
        for s in surfs:
            H_, W_ = s["known"].shape
            want = s["inside"].ravel()  # all of it: where the scan has texture too, it sets the photos' tone
            X = s["X"].reshape(-1, 3)[want]
            acc = np.zeros((len(X), 3))
            wsum = np.zeros(len(X))
            for k, (M, centre) in cams.items():
                q = np.c_[X, np.ones(len(X))] @ M.T
                u, v, w = q[:, 0] / q[:, 2], q[:, 1] / q[:, 2], q[:, 2]
                idx = np.where((w > 0.1) & (u >= 0.01) & (u < 0.99) & (v >= 0.01) & (v < 0.99))[0]
                if not len(idx):
                    continue
                zz = zbuf[k][(v[idx] * zh).astype(int), (u[idx] * zw).astype(int)]
                ray = X[idx] - centre
                dist = np.linalg.norm(ray, axis=1)
                cos = np.abs(ray @ s["normal"]) / dist
                ok = np.isfinite(zz) & (np.abs(w[idx] - zz) < 0.05 + 0.02 * w[idx]) & (cos > 0.3)
                for o in self.objects:
                    if not ok.any():
                        break
                    c_, s_ = np.cos(o["origin"]["rotation"]), np.sin(o["origin"]["rotation"])
                    hw, hd, hh = o["dims"]["width"] / 2 + 0.05, o["dims"]["depth"] / 2 + 0.05, o["dims"]["height"] + 0.05

                    def local(Q):
                        dx_, dz_ = Q[..., 0] - o["origin"]["x"], Q[..., 2] - o["origin"]["z"]
                        return np.stack([dx_ * c_ - dz_ * s_, Q[..., 1], dx_ * s_ + dz_ * c_], -1)

                    o0 = local(centre[None])[0]
                    e = local(X[idx]) - o0
                    with np.errstate(divide="ignore", invalid="ignore"):
                        t1 = (np.array([-hw, -0.05, -hd]) - o0) / e
                        t2 = (np.array([hw, hh, hd]) - o0) / e
                        tn = np.nanmax(np.minimum(t1, t2), 1)
                        tf = np.nanmin(np.maximum(t1, t2), 1)
                    ok &= ~((tn < tf) & (tf > 0) & (tn < 0.98))
                idx = idx[ok]
                if not len(idx):
                    continue
                wt = (cos[ok] / dist[ok]) ** 4
                im = self.image(k)
                acc[idx] += im[np.clip((v[idx] * im.shape[0]).astype(int), 0, im.shape[0] - 1), np.clip((u[idx] * im.shape[1]).astype(int), 0, im.shape[1] - 1)] * wt[:, None]
                wsum[idx] += wt
            seen = np.zeros(H_ * W_, bool)
            col = np.zeros((H_ * W_, 3))
            seen[np.where(want)[0]] = wsum > 0
            col[np.where(want)[0]] = acc / np.maximum(wsum, 1e-12)[:, None]
            seen = seen.reshape(H_, W_)
            seen = dilate(erode(seen, 1), 1) & seen  # lone specks are noise
            s["seen"], s["seen_img"] = seen, col.reshape(H_, W_, 3)

    # ----- 2. fill -----

    def fill(self, surfs):
        walls = [s for s in surfs if s["kind"] == "wall"]
        nw = len(walls)
        for s in surfs:
            img, known0, inside = s["img"], s["known"], s["inside"]
            if "seen" in s:
                seen, sn = s["seen"], s["seen_img"]
                # projected photos take the local tone of the scan's own texture where both exist
                both = known0 & seen
                if both.sum() > 500:
                    sn = sn + blur(push_pull(img - sn, both), 8)
                    # photo bits that still stand out from the scan's own tone around them (torn pale streaks) are
                    # left to the fill instead
                    ref = blur(push_pull(img, known0 & inside), 24).mean(-1)
                    r = sn.mean(-1) / np.maximum(ref, 8)
                    seen = seen & (r > 0.72) & (r < 1.38)
                img = np.where(known0[..., None], img, np.where(seen[..., None], sn, img))
                known = (known0 | seen) & inside
            else:
                known = known0 & inside
            s["img_real"], s["known_real"] = img, known

        out = {}
        for s in surfs:
            img, known, inside, name = s["img_real"], s["known_real"], s["inside"], s["name"]
            knownE = erode(known, 2)
            todo = ~knownE & inside
            cimg, csrc = img.copy(), knownE.copy()
            if s["ctx"] is not None:
                ck = erode(s["ctx_known"], 2) & ~knownE
                cimg[ck] = s["ctx"][ck]
                csrc |= ck
            lowsrc = colour_ok(cimg, csrc) & ~dilate(cimg.min(-1) > GLARE, 6)
            if lowsrc.sum() < 1000:
                lowsrc = csrc
            if s["kind"] == "wall":
                i = walls.index(s)
                E = 120
                prev, nxt = walls[(i - 1) % nw], walls[(i + 1) % nw]
                pk = colour_ok(prev["img_real"], erode(prev["known_real"], 2)) & ~dilate(prev["img_real"].min(-1) > GLARE, 6)
                nk = colour_ok(nxt["img_real"], erode(nxt["known_real"], 2)) & ~dilate(nxt["img_real"].min(-1) > GLARE, 6)
                ext = np.concatenate([prev["img_real"][:, -E:], cimg, nxt["img_real"][:, :E]], 1)
                em = np.concatenate([pk[:, -E:], lowsrc, nk[:, :E]], 1)
                pp = push_pull(ext, em)
                low, wide = blur(pp, 32)[:, E:-E], blur(pp, 128)[:, E:-E]
            else:
                pp = push_pull(cimg, lowsrc)
                low, wide = blur(pp, 32), blur(pp, 128)
            # deep inside a big hole the colour is a broad average, not blurred silhouettes of what stood at its edge
            deep = np.clip(blur(knownE[..., None].astype(float), 60)[..., 0] * 4.0, 0, 1)[..., None]
            low = low * deep + wide * (1 - deep)

            tex = texture_of(img)
            # Photos projected from afar are real but soft: they get grain too, copied from the scan's own sharp texture
            k0 = erode(s["known"] & inside, 2) & knownE
            # sunlight blown out in the scan is real but has no grain left: it gets some, and is toned down a little
            glare = dilate(img.min(-1) > GLARE, 4) & knownE
            k0 &= ~glare
            soft = knownE & ~k0
            # walls copy grain from the scan's own sharp texture; floor tiles read fine in the photos too, and need room
            src = plain_source(img, k0 if s["kind"] == "wall" else knownE, tex, glare_too=s["kind"] != "floor")
            need = max(1, int((~knownE & inside).sum()))
            # the copying runs in passes that reuse what it filled, so a modest plain patch is enough
            enough = lambda m: m.sum() >= 0.025 * need and m.sum() >= 3000
            if not enough(src):
                src = plain_source(img, knownE, tex, glare_too=s["kind"] != "floor")
            if os.environ.get("HOLEFILL_DEBUG"):
                print(name, "k0", int(k0.sum()), "knownE", int(knownE.sum()), "src", int(src.sum()), "need", need, flush=True)
            if enough(src):
                q = shift_fill(tex, src, ~k0)
            elif s["kind"] == "wall":
                prev, nxt = walls[(i - 1) % nw], walls[(i + 1) % nw]
                parts, masks = [], []
                for o in (prev, nxt):
                    t2 = texture_of(o["img_real"])
                    parts.append(t2)
                    masks.append(plain_source(o["img_real"], erode(o["known_real"], 2), t2))
                ext = np.concatenate([parts[0], tex, parts[1]], 1)
                em = np.concatenate([masks[0], np.zeros_like(knownE), masks[1]], 1)
                te = np.concatenate([np.zeros_like(masks[0]), ~k0, np.zeros_like(masks[1])], 1)
                W0 = parts[0].shape[1]
                if os.environ.get("HOLEFILL_DEBUG"):
                    print(name, "borrow", int(em.sum()), flush=True)
                q = shift_fill(ext, em, te)[:, W0:W0 + tex.shape[1]] if em.sum() >= 3000 else np.zeros_like(tex)
            else:
                q = np.zeros_like(tex)
            if knownE.any():
                # blown-out sunlight is not surface colour: the fill stays no brighter than most of the real surface
                # (a wall by a window is mostly glare, so it is held lower)
                cap = np.percentile(img[knownE].mean(-1), 70 if s["kind"] != "wall" else 55)
                low = low * np.minimum(1.0, cap / np.maximum(low.mean(-1, keepdims=True), 1))
            # copied texture fades further from real surface, so repeats far out stay faint
            near = np.clip(blur(knownE[..., None].astype(float), 40)[..., 0] * 3.0, 0, 1)[..., None]
            # (walls keep more of it: a plain wall with no grain at all looks painted on)
            far_amp = 0.45 if s["kind"] == "floor" else 0.55
            fill = low * (1.0 + q * (far_amp + (0.8 - far_amp) * near))
            a = np.asarray(Image.fromarray((todo * 255).astype("u1")).filter(ImageFilter.BoxBlur(3))).astype(float) / 255
            a = np.where(todo, 1.0, a)[..., None]
            final = img * (1 - a) + fill * a
            final[soft] *= 1.0 + 0.45 * q[soft]
            final[glare] = 0.6 * final[glare] + 0.4 * fill[glare]
            final[~inside] = fill[~inside]
            s["real_share"] = float((knownE & inside).sum() / max(1, inside.sum()))
            out[name] = final.clip(0, 255).astype(np.uint8)
        return out


def build(mesh_bytes, manifest, photo, pieces, polygon, ceiling, quality=88):
    """Returns ({file name: jpeg bytes}, planes metadata list)."""
    room = Room(mesh_bytes, manifest, photo, pieces, polygon, ceiling)
    surfs = room.surfaces()
    room.project_photos(surfs)
    images = room.fill(surfs)
    files, planes = {}, []
    for s in surfs:
        buf = io.BytesIO()
        Image.fromarray(images[s["name"]]).save(buf, "JPEG", quality=quality)
        files[f"{s['name']}.jpg"] = buf.getvalue()
        planes.append(dict(name=s["name"], kind=s["kind"], w=s["w"], h=s["h"], file=f"{s['name']}.jpg",
                           realShare=round(s["real_share"], 3), **s["meta"]))
    return files, planes


if __name__ == "__main__":
    # python holefill.py mesh.bin manifest.json kf_dir pieces.json polygon.json ceiling out_dir
    import sys
    import time
    from pathlib import Path

    mesh, man, kfd, pcs, polyf, ceil, outd = sys.argv[1:8]
    t0 = time.time()
    files, planes = build(Path(mesh).read_bytes(), json.loads(Path(man).read_text()), lambda k: f"{kfd}/kf_{k}.jpg",
                          json.loads(Path(pcs).read_text()), json.loads(Path(polyf).read_text()), float(ceil))
    Path(outd).mkdir(parents=True, exist_ok=True)
    for name, data in files.items():
        Path(outd, name).write_bytes(data)
    Path(outd, "planes.json").write_text(json.dumps(planes, indent=1))
    print(json.dumps([(p["name"], p["realShare"]) for p in planes]), f"{time.time() - t0:.1f}s")
