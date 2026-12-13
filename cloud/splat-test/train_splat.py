"""Temporary splat preview test (not part of the worker): trains Gaussian splats with gsplat (Apache-2.0) on a
Modal L4 from prep.py output (photos, ARKit cameras, starting points). Writes <name>.ply next to the input folder."""
import json
import os
import sys
import time
from pathlib import Path

import modal

SCRATCH = Path(os.environ.get("SPLAT_SCRATCH", "."))
NAMES = os.environ.get("SPLAT_NAMES", "splat_0938,splat_194c").split(",")

app = modal.App("scanspace-splat-test")
image = (
    modal.Image.from_registry("nvidia/cuda:12.1.1-devel-ubuntu22.04", add_python="3.11")
    .apt_install("git", "ninja-build", "build-essential")
    .pip_install("torch==2.4.0", "numpy<2", "pillow", "scipy", "ninja")
    .pip_install("gsplat==1.4.0", extra_index_url="https://docs.gsplat.studio/whl/pt24cu121")
)
for n in NAMES:
    if (SCRATCH / n).exists():
        image = image.add_local_dir(str(SCRATCH / n), f"/data/{n}")

ITERS = int(os.environ.get("SPLAT_ITERS", "12000"))
LONG_SIDE = 720


@app.function(image=image, gpu="L4", cpu=4.0, memory=24576, timeout=1500)
def train(name: str, iters: int = ITERS) -> dict:
    import numpy as np
    import torch
    import torch.nn.functional as F
    from PIL import Image
    from scipy.spatial import cKDTree
    from gsplat import rasterization
    from gsplat.strategy import DefaultStrategy

    t0 = time.time()
    d = Path(f"/data/{name}")
    cams = json.loads((d / "cameras.json").read_text())["frames"]
    dev = "cuda"
    imgs, viewmats, Ks = [], [], []
    for f in cams:
        im = Image.open(d / "images" / f["file"]).convert("RGB")
        s = LONG_SIDE / max(im.size)
        w, h = round(im.size[0] * s), round(im.size[1] * s)
        sx, sy = w / f["w"], h / f["h"]
        im = im.resize((w, h), Image.LANCZOS)
        imgs.append(torch.from_numpy(np.asarray(im)).float() / 255.0)
        fx, fy, cx, cy = f["K"]
        Ks.append(torch.tensor([[fx * sx, 0, cx * sx], [0, fy * sy, cy * sy], [0, 0, 1]], dtype=torch.float32))
        viewmats.append(torch.linalg.inv(torch.tensor(f["c2w"], dtype=torch.float32)))
    P = np.load(d / "points.npy").astype(np.float32)
    C = np.load(d / "colors.npy").astype(np.float32)
    campos = np.array([np.array(f["c2w"])[:3, 3] for f in cams])
    scene_scale = float(np.linalg.norm(campos - campos.mean(0), axis=1).max() * 1.1)

    dist, _ = cKDTree(P).query(P, k=4)
    scale0 = np.log(np.clip(dist[:, 1:].mean(1), 1e-3, 0.2))
    n = len(P)
    SH = 3
    C0 = 0.28209479177387814
    params = torch.nn.ParameterDict({
        "means": torch.nn.Parameter(torch.from_numpy(P)),
        "scales": torch.nn.Parameter(torch.from_numpy(np.repeat(scale0[:, None], 3, 1)).float()),
        "quats": torch.nn.Parameter(torch.tensor([[1.0, 0, 0, 0]]).repeat(n, 1)),
        "opacities": torch.nn.Parameter(torch.logit(torch.full((n,), 0.1))),
        "sh0": torch.nn.Parameter(torch.from_numpy((C - 0.5) / C0)[:, None, :].float()),
        "shN": torch.nn.Parameter(torch.zeros(n, (SH + 1) ** 2 - 1, 3)),
    }).to(dev)
    lrs = {"means": 1.6e-4 * scene_scale, "scales": 5e-3, "quats": 1e-3, "opacities": 5e-2, "sh0": 2.5e-3, "shN": 2.5e-3 / 20}
    opts = {k: torch.optim.Adam([{"params": params[k], "lr": lr, "name": k}], eps=1e-15) for k, lr in lrs.items()}
    sched = torch.optim.lr_scheduler.ExponentialLR(opts["means"], gamma=0.01 ** (1.0 / iters))
    strategy = DefaultStrategy(refine_stop_iter=int(iters * 0.6), reset_every=3000, refine_every=100, verbose=False)
    strategy.check_sanity(params, opts)
    state = strategy.initialize_state(scene_scale=scene_scale)

    imgs_gpu = [im.to(dev) for im in imgs]
    Ks = torch.stack(Ks).to(dev)
    viewmats = torch.stack(viewmats).to(dev)
    rng = np.random.default_rng(0)
    losses = []
    for step in range(iters):
        i = int(rng.integers(len(imgs_gpu)))
        gt = imgs_gpu[i]
        h, w = gt.shape[:2]
        sh_deg = min(SH, step // 1000)
        colors = torch.cat([params["sh0"], params["shN"]], 1)
        render, alpha, info = rasterization(
            params["means"], F.normalize(params["quats"], dim=-1), torch.exp(params["scales"]),
            torch.sigmoid(params["opacities"]), colors, viewmats[i:i + 1], Ks[i:i + 1], w, h, sh_degree=sh_deg,
            packed=False,
        )
        strategy.step_pre_backward(params, opts, state, step, info)
        loss = (render[0] - gt).abs().mean()
        loss.backward()
        strategy.step_post_backward(params, opts, state, step, info, packed=False)
        for o in opts.values():
            o.step()
            o.zero_grad(set_to_none=True)
        sched.step()
        if step % 1000 == 0:
            losses.append([step, round(loss.item(), 4), len(params["means"])])
            print(name, step, losses[-1], round(time.time() - t0), flush=True)

    # Standard 3DGS .ply
    with torch.no_grad():
        m = params["means"].cpu().numpy()
        fdc = params["sh0"].cpu().numpy().reshape(len(m), 3)
        frest = params["shN"].cpu().numpy().transpose(0, 2, 1).reshape(len(m), -1)
        op = params["opacities"].cpu().numpy()[:, None]
        sc = params["scales"].cpu().numpy()
        q = F.normalize(params["quats"], dim=-1).cpu().numpy()
    cols = ["x", "y", "z", "nx", "ny", "nz"] + [f"f_dc_{i}" for i in range(3)] + [f"f_rest_{i}" for i in range(frest.shape[1])] + ["opacity"] + [f"scale_{i}" for i in range(3)] + [f"rot_{i}" for i in range(4)]
    data = np.concatenate([m, np.zeros_like(m), fdc, frest, op, sc, q], 1).astype(np.float32)
    head = "ply\nformat binary_little_endian 1.0\nelement vertex %d\n" % len(m) + "".join(f"property float {c}\n" for c in cols) + "end_header\n"
    ply = head.encode() + data.tobytes()
    return {"name": name, "ply": ply, "seconds": round(time.time() - t0), "splats": len(m), "losses": losses}


@app.local_entrypoint()
def main():
    for r in train.map(NAMES):
        out = SCRATCH / f"{r['name']}.ply"
        out.write_bytes(r["ply"])
        print(r["name"], "seconds", r["seconds"], "splats", r["splats"], "losses", r["losses"][-3:], "->", out)
