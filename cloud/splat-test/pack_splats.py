"""Packs train_furniture.py's splats for the viewer: 40 bytes each, see scanSplats.js; views.json beside it says which
photos saw which 20 cm cube, and from where. usage: pack_splats.py in.npz out.splats photos_dir"""
import json
import sys
from pathlib import Path
import numpy as np
from PIL import Image

a = np.load(sys.argv[1])
P = a["means"].astype(np.float32)
q = a["quats"].astype(np.float64)
q /= np.linalg.norm(q, axis=1, keepdims=True)
w, x, y, z = q.T
R = np.stack([1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y), 2 * (x * y + w * z), 1 - 2 * (x * x + z * z),
              2 * (y * z - w * x), 2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)], 1).reshape(-1, 3, 3)
M = R * np.exp(a["scales"].astype(np.float64))[:, None]
S = M @ M.transpose(0, 2, 1) * 1e4   # cm2
n = len(P)
out = np.zeros(n, dtype=[("p", "<f4", 3), ("c", "u1", 4), ("s", "<f2", 6), ("h", "i1", 12)])
out["p"] = P
rgb = 0.5 + 0.28209479177387814 * a["sh0"].astype(np.float32).reshape(n, 3)
alpha = 1 / (1 + np.exp(-a["opacities"].astype(np.float32)))
out["c"] = np.clip(np.concatenate([rgb, alpha[:, None]], 1) * 255 + 0.5, 0, 255).astype(np.uint8)
out["s"] = S[:, [0, 0, 0, 1, 1, 2], [0, 1, 2, 1, 2, 2]]
out["h"][:, :9] = np.clip(a["shN"].astype(np.float32).reshape(n, 9), -1, 1) * 127
# how many photos really saw it (in the picture, and at the depth that photo measured there): a piece few photos saw is
# better drawn as the scan's own surface. Every 8th splat is enough to tell; -1 = not counted
d = Path(sys.argv[3])
D = np.load(d / "depths.npy", mmap_mode="r")
some = np.arange(0, n, 8)
X = np.concatenate([P[some], np.ones((len(some), 1), np.float32)], 1)
seen = np.zeros(len(some), int)
through = np.zeros(len(some), int)      # photos that saw farther than it, straight through where it is
look = np.zeros((len(some), 3), np.float32)  # the photos' own colour there, added up
CUBE = 0.2
cube = np.floor(P[some] / CUBE).astype(int)
keys, at, many = np.unique(cube, axis=0, return_inverse=True, return_counts=True)
at = at.reshape(-1)
saw = [[] for _ in keys]
eyes = []
for i, f in enumerate(json.loads((d / "cameras.json").read_text())["frames"]):
    c = X @ a["w2c"][i][:3].astype(np.float32).T
    fx, fy, cx, cy = f["K"]
    h, w = D[i].shape
    zc = np.maximum(c[:, 2], 1e-3)
    u, v = (c[:, 0] / zc * fx + cx) * w / f["w"], (c[:, 1] / zc * fy + cy) * h / f["h"]
    ok = np.flatnonzero((c[:, 2] > 0.15) & (u >= 0) & (v >= 0) & (u < w) & (v < h))
    z = np.asarray(D[i], np.float32)[v[ok].astype(int), u[ok].astype(int)]
    hit = ok[np.abs(z - c[ok, 2]) < 0.03 + 0.04 * z]
    seen[hit] += 1
    through[ok[z - c[ok, 2] >= 0.03 + 0.04 * z]] += 1
    pic = np.asarray(Image.open(d / "images" / f["file"]).convert("RGB"), np.float32) / 255
    look[hit] += pic[(v[hit] / h * pic.shape[0]).astype(int), (u[hit] / w * pic.shape[1]).astype(int)]
    eyes.append([round(float(v), 3) for v in np.linalg.inv(a["w2c"][i].astype(np.float64))[:3, 3]])
    # (a photo counts for a cube when it shows a fair part of it: a piece's far side is never seen whole)
    for k in np.flatnonzero(np.bincount(at[hit], minlength=len(keys)) >= np.maximum(2, 0.2 * many)):
        saw[k].append(i)
out["h"][:, 9] = -1
out["h"][some, 9] = np.minimum(seen, 127)
# and how far to trust it: the share of photos that saw through it, and how far its colour is from theirs (3+ photos)
out["h"][:, 10:] = -1
out["h"][some, 10] = np.where(seen + through > 0, through / np.maximum(seen + through, 1) * 127, -1)
out["h"][some, 11] = np.where(seen >= 3, np.abs(np.clip(rgb[some], 0, 1) - look / np.maximum(seen, 1)[:, None]).mean(1) * 127, -1)
out.tofile(sys.argv[2])
views = {"cube": CUBE, "eyes": eyes, "saw": {",".join(map(str, k)): s for k, s in zip(keys.tolist(), saw) if s}}
Path(sys.argv[2]).with_name("views.json").write_text(json.dumps(views, separators=(",", ":")))
print(n, "splats", round(out.nbytes / 1e6, 1), "MB")
