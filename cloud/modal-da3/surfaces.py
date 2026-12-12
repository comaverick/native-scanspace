"""Filled room surfaces: each wall, the floor and the ceiling of a finished scan as one flat photo, with the holes
(and the spots behind and under every movable piece) filled by LaMa, then matched to the real colours around them.

Used by the cloud worker after the mesh step; runs on its own with numpy + Pillow, and LaMa only for `fill`.
"""
from __future__ import annotations

import io
import json
import struct

import numpy as np
from PIL import Image, ImageFilter

PX_PER_M = 200
# Spots behind and under a piece are filled this much wider than its box
PIECE_MARGIN = 0.06
# A piece this close to a wall hides it up to its height
WALL_GAP = 0.35


def load_mesh(mesh_bytes: bytes, manifest: dict):
    """SCM1 v2 mesh as (positions + uv per vertex, triangles, keyframe index per triangle or -1)."""
    _, _, nv, ni = struct.unpack("<4I", mesh_bytes[:16])
    V = np.frombuffer(mesh_bytes, "<f4", nv * 11, 16).reshape(nv, 11)
    I = np.frombuffer(mesh_bytes, "<u2", ni, 16 + nv * 44).astype(np.int64).copy()
    K = np.full(ni // 3, -1)
    for kf in manifest["keyframes"]:
        a, n = kf["indexOffset"], kf["indexCount"]
        if n and I[a:a + n].max() < kf["vertexCount"]:
            I[a:a + n] += kf["vertexOffset"]
        raw = kf.get("rawKfIndex")
        if raw is not None and "kf_" in str(kf.get("textureFile") or ""):
            K[a // 3:(a + n) // 3] = int(raw)
    return V, I.reshape(-1, 3), K


def _push_pull(img: np.ndarray, hole: np.ndarray) -> np.ndarray:
    """Smooth colour field that keeps the known pixels and spreads them into the holes."""
    def resize(a, w, h):
        return np.stack([np.asarray(Image.fromarray(a[..., k].astype("f4"), "F").resize((w, h), Image.BILINEAR)) for k in range(3)], -1)

    levels = [(img * (~hole)[..., None], (~hole).astype(np.float64))]
    while min(levels[-1][1].shape) > 2:
        c, w = levels[-1]
        h2, w2 = (c.shape[0] // 2) * 2, (c.shape[1] // 2) * 2
        levels.append((c[:h2, :w2].reshape(h2 // 2, 2, w2 // 2, 2, 3).sum((1, 3)), w[:h2, :w2].reshape(h2 // 2, 2, w2 // 2, 2).sum((1, 3))))
    col = levels[-1][0] / np.maximum(levels[-1][1], 1e-6)[..., None]
    for c, w in reversed(levels[:-1]):
        up = resize(col, c.shape[1], c.shape[0])
        own = c / np.maximum(w, 1e-6)[..., None]
        a = np.clip(w, 0, 1)[..., None]
        col = own * a + up * (1 - a)
    return col


def _blur(a: np.ndarray, factor: int = 16) -> np.ndarray:
    h, w = a.shape[:2]

    def resize(x, ww, hh):
        return np.stack([np.asarray(Image.fromarray(x[..., k].astype("f4"), "F").resize((ww, hh), Image.BILINEAR)) for k in range(3)], -1)

    return resize(resize(a, max(2, w // factor), max(2, h // factor)), w, h)


class Unwrapper:
    def __init__(self, mesh_bytes, manifest, texture_path, pieces, polygon, ceiling):
        """texture_path(k) gives the photo of raw keyframe k; pieces as scan_pieces_cli.mjs writes them."""
        self.V, self.T, self.K = load_mesh(mesh_bytes, manifest)
        self.texture_path = texture_path
        self.textures = {}
        self.pieces = pieces
        self.poly = np.array(polygon, dtype=np.float64)
        self.ceiling = float(ceiling)
        P = self.V[:, :3].astype(np.float64)
        self.P = P
        T = self.T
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

    def _texture(self, k):
        if k not in self.textures:
            self.textures[k] = np.asarray(Image.open(self.texture_path(k)).convert("RGB"))
        return self.textures[k]

    def _corners(self, o, margin=0.0):
        c, s = np.cos(o["origin"]["rotation"]), np.sin(o["origin"]["rotation"])
        hw, hd = o["dims"]["width"] / 2 + margin, o["dims"]["depth"] / 2 + margin
        ox, oz = o["origin"]["x"], o["origin"]["z"]
        return [(ox + u * c + v * s, oz - u * s + v * c) for u, v in [(-hw, -hd), (hw, -hd), (hw, hd), (-hw, hd)]]

    def _unwrap(self, name, sel, to2d, w, h, inside=None, extra=None):
        V, T, K = self.V, self.T, self.K
        t = np.where(sel & (K >= 0))[0]
        U = to2d(self.P)
        x, y = U[:, 0] * PX_PER_M, U[:, 1] * PX_PER_M
        tt = T[t]
        a2 = np.abs((x[tt[:, 1]] - x[tt[:, 0]]) * (y[tt[:, 2]] - y[tt[:, 0]]) - (x[tt[:, 2]] - x[tt[:, 0]]) * (y[tt[:, 1]] - y[tt[:, 0]])) / 2
        # Random points on each triangle, more on bigger ones, coloured from its photo
        n = np.clip(a2 * 8 + 8, 8, 80000).astype(int)
        ti = np.repeat(np.arange(len(t)), n)
        rng = np.random.default_rng(0)
        ra, rb = rng.random(len(ti)), rng.random(len(ti))
        flip = ra + rb > 1
        ra[flip], rb[flip] = 1 - ra[flip], 1 - rb[flip]
        Wt = np.c_[1 - ra - rb, ra, rb]
        sx = (Wt * x[tt[ti]]).sum(1)
        sy = (Wt * y[tt[ti]]).sum(1)
        uv = (V[T[t[ti]]][:, :, 3:5] * Wt[:, :, None]).sum(1)
        col = np.zeros((len(ti), 3))
        for k in np.unique(K[t[ti]]):
            m = K[t[ti]] == k
            im = self._texture(int(k))
            col[m] = im[np.clip((uv[m, 1] * im.shape[0]).astype(int), 0, im.shape[0] - 1), np.clip((uv[m, 0] * im.shape[1]).astype(int), 0, im.shape[1] - 1)]
        W_, H_ = max(1, int(w * PX_PER_M)), max(1, int(h * PX_PER_M))
        g = (sx >= 0) & (sx < W_) & (sy >= 0) & (sy < H_)
        pix = (H_ - 1 - sy[g].astype(int)) * W_ + sx[g].astype(int)
        acc = np.zeros((W_ * H_, 3))
        cnt = np.zeros(W_ * H_)
        np.add.at(acc, pix, col[g])
        np.add.at(cnt, pix, 1)
        img = (acc / np.maximum(cnt, 1)[:, None]).reshape(H_, W_, 3)
        hole = (cnt == 0).reshape(H_, W_)
        gx, gy = np.meshgrid((np.arange(W_) + 0.5) / PX_PER_M, (H_ - 1 - np.arange(H_) + 0.5) / PX_PER_M)
        ins = np.ones_like(hole)
        if inside is not None:
            ins = inside(gx, gy)
            hole |= ~ins
        if extra is not None:
            hole |= extra(gx, gy)
        return {"name": name, "w": w, "h": h, "image": img, "hole": hole, "inside": ins}

    def surfaces(self):
        """Flat photos with hole masks: one per wall, then the floor and the ceiling."""
        P, C, N, poly = self.P, self.C, self.N, self.poly
        out = []
        for i in range(len(poly)):
            a, b = poly[i], poly[(i + 1) % len(poly)]
            L = float(np.linalg.norm(b - a))
            if L < 0.1:
                continue
            d = (b - a) / L
            n = np.array([-d[1], d[0]]) * self.inward
            dist = (C[:, 0] - a[0]) * n[0] + (C[:, 2] - a[1]) * n[1]
            along = (C[:, 0] - a[0]) * d[0] + (C[:, 2] - a[1]) * d[1]
            facing = (np.abs(N[:, 1]) < 0.5) & (np.abs(N[:, 0] * n[0] + N[:, 2] * n[1]) > 0.75) & (along > -0.05) & (along < L + 0.05)
            near = facing & (dist > -0.3) & (dist < 0.6)
            off = float(np.median(dist[near])) if near.any() else 0.0
            sel = self.shell & facing & (np.abs(dist - off) < 0.10)

            def shadow(gx, gy, a=a, d=d, n=n, off=off):
                m = np.zeros(gx.shape, bool)
                for o in self.pieces["objects"]:
                    cs = self._corners(o)
                    if min((x - a[0]) * n[0] + (z - a[1]) * n[1] - off for x, z in cs) > WALL_GAP:
                        continue
                    us = [(x - a[0]) * d[0] + (z - a[1]) * d[1] for x, z in cs]
                    m |= (gx > min(us) - PIECE_MARGIN) & (gx < max(us) + PIECE_MARGIN) & (gy < o["dims"]["height"] + PIECE_MARGIN)
                return m

            s = self._unwrap(f"wall{i}", sel, lambda Q, a=a, d=d: np.c_[(Q[:, 0] - a[0]) * d[0] + (Q[:, 2] - a[1]) * d[1], Q[:, 1]], L, self.ceiling, extra=shadow)
            s.update(kind="wall", a=a.tolist(), b=b.tolist(), offset=off, inward=self.inward)
            out.append(s)

        mn, mx = poly.min(0), poly.max(0)
        Q = np.c_[poly[:, 0] - mn[0], mx[1] - poly[:, 1]]

        def inside(gx, gy):
            r = np.zeros(gx.shape, bool)
            for i in range(len(Q)):
                (x1, y1), (x2, y2) = Q[i], Q[(i + 1) % len(Q)]
                r ^= ((y1 > gy) != (y2 > gy)) & (gx < (x2 - x1) * (gy - y1) / (y2 - y1 + 1e-12) + x1)
            return r

        def feet(gx, gy):
            x, z = gx + mn[0], mx[1] - gy
            m = np.zeros(gx.shape, bool)
            for o in self.pieces["objects"]:
                c, s_ = np.cos(o["origin"]["rotation"]), np.sin(o["origin"]["rotation"])
                dx, dz = x - o["origin"]["x"], z - o["origin"]["z"]
                m |= (np.abs(dx * c - dz * s_) < o["dims"]["width"] / 2 + PIECE_MARGIN) & (np.abs(dx * s_ + dz * c) < o["dims"]["depth"] / 2 + PIECE_MARGIN)
            return m

        plan = lambda Q_: np.c_[Q_[:, 0] - mn[0], mx[1] - Q_[:, 2]]
        w, h = float(mx[0] - mn[0]), float(mx[1] - mn[1])
        floor = self._unwrap("floor", (self.shell | self.under) & (C[:, 1] < 0.04) & (N[:, 1] > 0.9), plan, w, h, inside, feet)
        ceiling = self._unwrap("ceiling", (C[:, 1] > self.ceiling - 0.15) & (N[:, 1] < -0.8), plan, w, h, inside)
        for s in (floor, ceiling):
            s.update(kind=s["name"], min=mn.tolist(), max=mx.tolist(), polygon=poly.tolist())
        out += [floor, ceiling]
        return out


class Lama:
    """Big LaMa (TorchScript), as in the LaMa project's release; holes are 1 in the mask."""

    def __init__(self, weights_path: str, device: str = "cuda"):
        import torch

        self.torch = torch
        self.device = torch.device(device)
        self.model = torch.jit.load(weights_path, map_location=self.device).eval()

    def __call__(self, image: np.ndarray, hole: np.ndarray) -> np.ndarray:
        torch = self.torch
        h, w = hole.shape
        ph, pw = (8 - h % 8) % 8, (8 - w % 8) % 8
        img = np.pad(image.astype(np.float32) / 255.0, ((0, ph), (0, pw), (0, 0)), mode="reflect")
        # A little wider than the hole itself, so its torn edge is redone too
        mask = np.asarray(Image.fromarray((hole * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(7))) > 0
        mask = np.pad(mask.astype(np.float32), ((0, ph), (0, pw)), mode="reflect")
        with torch.inference_mode():
            t_img = torch.from_numpy(img).permute(2, 0, 1)[None].to(self.device)
            t_mask = torch.from_numpy(mask)[None, None].to(self.device)
            out = self.model(t_img, t_mask)[0].permute(1, 2, 0).clamp(0, 1).cpu().numpy()
        return out[:h, :w] * 255.0


def finish(surface: dict, filled: np.ndarray) -> np.ndarray:
    """LaMa keeps its fine texture; the colour comes from the real surface around each hole."""
    hole = surface["hole"]
    low = _blur(_push_pull(surface["image"], hole))
    detail = filled - _blur(filled)
    out = filled.copy()
    m = hole & surface["inside"]
    out[m] = (low + detail * 0.9)[m]
    return out.clip(0, 255).astype(np.uint8)


def fill_all(unwrapper: Unwrapper, lama: Lama, quality: int = 88):
    """Returns ({name: jpeg bytes}, planes metadata for the manifest)."""
    files, planes = {}, []
    for s in unwrapper.surfaces():
        filled = lama(s["image"], s["hole"])
        buf = io.BytesIO()
        Image.fromarray(finish(s, filled)).save(buf, "JPEG", quality=quality)
        files[f"{s['name']}.jpg"] = buf.getvalue()
        meta = {k: s[k] for k in ("name", "kind", "w", "h") if k in s}
        for k in ("a", "b", "offset", "inward", "min", "max", "polygon"):
            if k in s:
                meta[k] = s[k]
        meta["file"] = f"{s['name']}.jpg"
        meta["holeShare"] = round(float(s["hole"][s["inside"]].mean()), 3)
        planes.append(meta)
    return files, planes


if __name__ == "__main__":
    # Local check without LaMa: python surfaces.py mesh.bin manifest.json kf_dir pieces.json polygon.json ceiling out_dir
    import sys
    from pathlib import Path

    mesh, man, kfd, pcs, polyf, ceil, outd = sys.argv[1:8]
    u = Unwrapper(Path(mesh).read_bytes(), json.loads(Path(man).read_text()), lambda k: f"{kfd}/kf_{k}.jpg",
                  json.loads(Path(pcs).read_text()), json.loads(Path(polyf).read_text()), float(ceil))
    Path(outd).mkdir(parents=True, exist_ok=True)
    for s in u.surfaces():
        Image.fromarray(s["image"].clip(0, 255).astype(np.uint8)).save(f"{outd}/{s['name']}.png")
        Image.fromarray((s["hole"] * 255).astype(np.uint8)).save(f"{outd}/{s['name']}_hole.png")
        print(s["name"], round(float(s["hole"][s["inside"]].mean()), 3))
