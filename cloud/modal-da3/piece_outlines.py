"""Photo outlines for the scan's pieces (SAM 2.1, Apache-2.0), for the app's piece finder (scanObjects.js photoLabels).

Each piece the app's shape split finds is outlined in its two best photos (its box, a point on it, the other pieces'
points as "not this"). Every piece point is then voted inside or outside its own piece's outline over those photos.
The outside part counts only where, in two or more photos, SAM's automatic outlines show it as something of its own:
covering most of it and almost none of the inside part. The app cuts a piece between the two (and keeps together what
sits inside the other, like things on a shelf).

Output: {"version": 1, "points": [[x, y, z]], "labels": [n]} in mesh coordinates, one point per 2 cm, labelled only.
"""
import time

import numpy as np
from PIL import Image

SAM_MODEL = "facebook/sam2.1-hiera-large"
PHOTOS_PER_PIECE = 2
MIN_SEEN = 60            # piece triangles a photo must see to be used for it
AUTO_POINTS_PER_SIDE = 16
AUTO_MIN_SHARE, AUTO_MAX_SHARE = 0.002, 0.35   # automatic outlines smaller or bigger than this share of the photo are dropped
OWN_OBJECT_PHOTOS = 2    # photos that must show the outside part as its own thing


class _Views:
    """Projection of every piece triangle into each photo, and which of them the photo really sees (dense z-buffer)."""

    def __init__(self, room, allt, photo_size, seed=1):
        P, T = room.P, room.T
        rng = np.random.default_rng(seed)
        area = np.linalg.norm(np.cross(P[T[:, 1]] - P[T[:, 0]], P[T[:, 2]] - P[T[:, 0]]), axis=1) / 2
        ti = np.repeat(np.arange(len(T)), np.clip(area * 20000, 2, 200).astype(int))
        a, b = rng.random(len(ti)), rng.random(len(ti))
        f = a + b > 1
        a[f], b[f] = 1 - a[f], 1 - b[f]
        self.SP = P[T[ti, 0]] * (1 - a - b)[:, None] + P[T[ti, 1]] * a[:, None] + P[T[ti, 2]] * b[:, None]
        self.C = room.C[allt]
        self.cams = room.cameras()
        self.photo_size = photo_size
        self.cache = {}

    def keys(self):
        return [k for k in self.cams if self.cams[k] is not None]

    def get(self, k):
        if k in self.cache:
            return self.cache[k]
        M, cen = self.cams[k]
        W, H = self.photo_size(k)
        zw, zh = 270, 360
        qs = np.c_[self.SP, np.ones(len(self.SP))] @ M.T
        us, vs, ws = qs[:, 0] / qs[:, 2], qs[:, 1] / qs[:, 2], qs[:, 2]
        g = (ws > 0.05) & (us >= 0) & (us < 1) & (vs >= 0) & (vs < 1)
        z = np.full(zw * zh, np.inf)
        np.minimum.at(z, (vs[g] * zh).astype(int) * zw + (us[g] * zw).astype(int), ws[g])
        z = z.reshape(zh, zw)
        for _ in range(2):
            zp = np.pad(z, 1, constant_values=np.inf)
            z = np.where(np.isfinite(z), z, np.min([zp[1 + oy:1 + oy + zh, 1 + ox:1 + ox + zw] for oy in (-1, 0, 1) for ox in (-1, 0, 1)], 0))
        q = np.c_[self.C, np.ones(len(self.C))] @ M.T
        u, v, w = q[:, 0] / q[:, 2], q[:, 1] / q[:, 2], q[:, 2]
        ok = (w > 0.05) & (u >= 0.005) & (u < 0.995) & (v >= 0.005) & (v < 0.995)
        zz = np.where(ok, z[np.clip((v * zh).astype(int), 0, zh - 1), np.clip((u * zw).astype(int), 0, zw - 1)], np.inf)
        seen = ok & (w < zz + 0.03 + 0.01 * w)
        out = (seen, u * W, v * H, w, W, H, np.asarray(cen))
        self.cache[k] = out
        return out


def make_prompts(views, owner, n_pieces):
    """{photo key: {piece index: {box, point, neg}}} for each piece's best photos."""
    keys = views.keys()
    seen_count = {k: views.get(k)[0] for k in keys}
    out = {}
    for pi in range(n_pieces):
        mine = owner == pi
        ranked = sorted(((int((seen_count[k] & mine).sum()), k) for k in keys), reverse=True)
        picked = []
        for n, k in ranked:
            if n < MIN_SEEN:
                break
            if all(abs(k - q) >= 2 for q in picked):
                picked.append(k)
            if len(picked) == PHOTOS_PER_PIECE:
                break
        for k in picked:
            seen, x, y = views.get(k)[:3]
            s = seen & mine
            xs, ys = x[s], y[s]
            box = [float(np.percentile(xs, 2)), float(np.percentile(ys, 2)), float(np.percentile(xs, 98)), float(np.percentile(ys, 98))]
            mx, my = np.median(xs), np.median(ys)
            j = int(np.argmin((xs - mx) ** 2 + (ys - my) ** 2))
            prompt = {"box": box, "point": [float(xs[j]), float(ys[j])], "neg": []}
            for pj in range(n_pieces):
                if pj == pi:
                    continue
                so = seen & (owner == pj)
                if so.sum() < 30:
                    continue
                ox, oy = x[so], y[so]
                inb = (ox > box[0]) & (ox < box[2]) & (oy > box[1]) & (oy < box[3])
                if inb.sum() < 20:
                    continue
                cx, cy = np.median(ox[inb]), np.median(oy[inb])
                jj = int(np.argmin((ox[inb] - cx) ** 2 + (oy[inb] - cy) ** 2))
                prompt["neg"].append([float(ox[inb][jj]), float(oy[inb][jj])])
            out.setdefault(k, {})[pi] = prompt
    return out


_sam = None


def sam_model(device="cuda"):
    """SAM 2, loaded once per container."""
    global _sam
    if _sam is None:
        from sam2.build_sam import build_sam2_hf
        _sam = build_sam2_hf(SAM_MODEL, device=device)
    return _sam


def segment(prompts, image_of, device="cuda"):
    """SAM 2 outlines: the prompted mask per (photo, piece), and the automatic outlines of each prompted photo (1/4 size)."""
    import torch
    from sam2.automatic_mask_generator import SAM2AutomaticMaskGenerator
    from sam2.sam2_image_predictor import SAM2ImagePredictor

    model = sam_model(device)
    pred = SAM2ImagePredictor(model)
    gen = SAM2AutomaticMaskGenerator(model, points_per_side=AUTO_POINTS_PER_SIDE, points_per_batch=128,
                                     pred_iou_thresh=0.7, stability_score_thresh=0.88, min_mask_region_area=400)
    masks, auto = {}, {}
    with torch.inference_mode(), torch.autocast(device, dtype=torch.bfloat16):
        for k, prs in prompts.items():
            img = image_of(k)
            pred.set_image(img)
            for pi, p in prs.items():
                pts = [p["point"]] + p["neg"]
                lab = [1] + [0] * len(p["neg"])
                m, scores, _ = pred.predict(point_coords=np.array(pts), point_labels=np.array(lab), box=np.array(p["box"]), multimask_output=True)
                masks[(k, pi)] = m[int(np.argmax(scores))] > 0
            small = []
            for a in gen.generate(img):
                share = a["area"] / (img.shape[0] * img.shape[1])
                if AUTO_MIN_SHARE <= share <= AUTO_MAX_SHARE:
                    small.append(np.asarray(Image.fromarray(a["segmentation"].astype(np.uint8) * 255).resize((img.shape[1] // 4, img.shape[0] // 4))) > 127)
            auto[k] = small
    return masks, auto


def segment_shared(prompts, jpeg_of, others, send):
    """segment() with the photos shared out over this GPU and `others` more: send((jpegs, prompts)) starts one at once
    and returns a function that waits for its packed result. A share that fails elsewhere is done here."""
    from io import BytesIO
    keys = list(prompts)
    shares = [keys[i::others + 1] for i in range(others + 1)]
    away = [({k: jpeg_of(k) for k in sh}, {k: prompts[k] for k in sh}) for sh in shares[1:] if sh]
    waiting = []
    for share in away:
        try:
            waiting.append(send(share))
        except Exception:  # noqa: BLE001 - done here below
            waiting.append(None)
    here = lambda k: np.asarray(Image.open(BytesIO(jpeg_of(k))).convert("RGB"))
    masks, auto = segment({k: prompts[k] for k in shares[0]}, here)
    for sh, result in zip([s for s in shares[1:] if s], waiting):
        try:
            m, a = unpack(result())
        except Exception as exc:  # noqa: BLE001
            print("photos outlined here instead:", str(exc)[-200:], flush=True)
            m, a = segment({k: prompts[k] for k in sh}, here)
        masks.update(m)
        auto.update(a)
    return masks, auto


def pack(result):
    f = lambda m: (m.shape, np.packbits(m).tobytes())
    return {k: f(m) for k, m in result[0].items()}, {k: [f(m) for m in ms] for k, ms in result[1].items()}


def unpack(result):
    f = lambda t: np.unpackbits(np.frombuffer(t[1], np.uint8), count=t[0][0] * t[0][1]).reshape(t[0]).astype(bool)
    return {k: f(t) for k, t in result[0].items()}, {k: [f(t) for t in ts] for k, ts in result[1].items()}


def vote(room, views, allt, owner, n_pieces, prompts, masks, auto):
    """Inside/outside label per piece point (2*piece, 2*piece+1, -1 unknown), then the photo-agreement check."""
    P, T = room.P, room.T
    N = np.cross(P[T[:, 1]] - P[T[:, 0]], P[T[:, 2]] - P[T[:, 0]])
    N /= np.linalg.norm(N, axis=1, keepdims=True) + 1e-12
    vin = np.zeros(len(allt))
    vout = np.zeros(len(allt))
    for k, prs in prompts.items():
        seen, x, y, w, W, H, cen = views.get(k)
        vd = views.C - cen[None]
        vd /= np.linalg.norm(vd, axis=1, keepdims=True)
        qv = np.abs((N[allt] * vd).sum(1)) / np.maximum(w, 0.3)
        px = np.clip(x.astype(int), 0, W - 1)
        py = np.clip(y.astype(int), 0, H - 1)
        for pi in prs:
            m = masks[(k, pi)]
            mine = seen & (owner == pi)
            inside = mine & m[py, px]
            outside = mine & ~m[py, px]
            vin[inside] += qv[inside]
            vout[outside] += qv[outside]
    lab = np.where(vin > 2 * vout, 2 * owner, np.where(vout > 3 * vin, 2 * owner + 1, -1))
    agree = np.zeros(n_pieces, int)
    for k, ms in auto.items():
        if not ms:
            continue
        seen, x, y, w, W, H, _ = views.get(k)
        h4, w4 = ms[0].shape
        px = np.clip((x / W * w4).astype(int), 0, w4 - 1)
        py = np.clip((y / H * h4).astype(int), 0, h4 - 1)
        for pi in range(n_pieces):
            I = seen & (lab == 2 * pi)
            O = seen & (lab == 2 * pi + 1)
            if O.sum() < 40 or I.sum() < 40:
                continue
            covered = np.zeros(len(O), bool)
            for m in ms:
                inm = m[py, px]
                if (I & inm).sum() <= 0.15 * I.sum():
                    covered |= O & inm
            if covered.sum() >= 0.5 * O.sum():
                agree[pi] += 1
    for pi in range(n_pieces):
        if agree[pi] < OWN_OBJECT_PHOTOS:
            lab[(owner == pi) & (lab == 2 * pi + 1)] = -1
    return lab, agree


def compact(points, labels, cell=0.02):
    """One labelled point per 2 cm cell, rounded to the centimetre."""
    keep = labels >= 0
    pts, lab = points[keep], labels[keep]
    _, first = np.unique(np.floor(pts / cell).astype(np.int64), axis=0, return_index=True)
    first.sort()
    return {"version": 1, "points": np.round(pts[first], 2).tolist(), "labels": lab[first].astype(int).tolist()}


def build(mesh_bytes, manifest, photo_path, pieces, polygon, ceiling, device="cuda", others=0, send=None):
    """photo_path(k) -> keyframe JPEG path. Returns (labels json dict, stats)."""
    import holefill

    room = holefill.Room(mesh_bytes, manifest, photo_path, pieces, polygon, ceiling)
    tris = [np.asarray(t, dtype=np.int64) for t in pieces["pieces"]]
    n = len(tris)
    if n == 0:
        return {"version": 1, "points": [], "labels": []}, {"pieces": 0}
    allt = np.concatenate(tris)
    owner = np.concatenate([np.full(len(t), i) for i, t in enumerate(tris)])
    sizes = {}

    def photo_size(k):
        if k not in sizes:
            sizes[k] = Image.open(photo_path(k)).size
        return sizes[k]

    t0 = time.time()
    views = _Views(room, allt, photo_size)
    prompts = make_prompts(views, owner, n)
    t1 = time.time()
    def jpeg_of(k):
        with open(photo_path(k), "rb") as f:
            return f.read()
    if others and send:
        masks, auto = segment_shared(prompts, jpeg_of, others, send)
    else:
        masks, auto = segment(prompts, lambda k: np.asarray(Image.open(photo_path(k)).convert("RGB")), device)
    t2 = time.time()
    labels, agree = vote(room, views, allt, owner, n, prompts, masks, auto)
    out = compact(room.C[allt], labels)
    stats = {"pieces": n, "photos": len(prompts), "outlines": len(masks), "autoOutlines": sum(len(v) for v in auto.values()),
             "points": len(out["points"]), "ownObjectPhotos": agree.tolist(),
             "sec": {"views": round(t1 - t0, 1), "sam": round(t2 - t1, 1), "vote": round(time.time() - t2, 1)}}
    return out, stats
