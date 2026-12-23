"""Splat test 2 (not part of the worker): one scan's room as Gaussian splats from all its photos, held to the measured
depths, with each photo's camera and brightness corrected on the way. Every 8th photo is kept out of training to judge
by. Input: <SPLAT_SCRATCH>/<SPLAT_NAME> from prep.py plus depths.npy (float16, photos x h x w).
Writes <name>_splats.npz (room frame), <name>_report.json and <name>_test/*.jpg (photo | splats)."""
import io
import json
import os
import sys
import time
from pathlib import Path

try:
    import modal
except (ImportError, RuntimeError):
    modal = None      # the training half, in its own Python

if modal:
    SCRATCH = Path(os.environ.get("SPLAT_SCRATCH", "."))
    NAME = os.environ.get("SPLAT_NAME", "d9ea")
    ITERS = int(os.environ.get("SPLAT_ITERS", "30000"))
    CAP = int(os.environ.get("SPLAT_CAP", "1200000"))
    ALL = os.environ.get("SPLAT_ALL", "0") == "1"      # learn from every photo, none kept out: for a room with few
    GPU = os.environ.get("SPLAT_GPU", "A100-40GB")

    app = modal.App("scanspace-splat-test")
    # gsplat's ready-made build is for Python 3.10 (Ubuntu's own); Modal itself needs 3.11, so training runs beside it
    GS = "/opt/gs/bin"
    image = (
        modal.Image.from_registry("nvidia/cuda:12.1.1-devel-ubuntu22.04", add_python="3.11")
        .apt_install("python3.10-venv", "ninja-build", "build-essential")
        .run_commands("/usr/bin/python3.10 -m venv /opt/gs", f"{GS}/pip install torch==2.4.0 'numpy<2' pillow scipy ninja",
                      f"{GS}/pip install gsplat==1.4.0+pt24cu121 --extra-index-url https://docs.gsplat.studio/whl/pt24cu121")
        .add_local_file(__file__, "/root/train_furniture.py")
    )
    if (SCRATCH / NAME).exists():
        image = image.add_local_dir(str(SCRATCH / NAME), "/data")

    @app.function(image=image, gpu=GPU, cpu=4.0, memory=24576, timeout=2400)
    def train(iters: int, cap: int, every: bool = False) -> dict:
        import pickle
        import subprocess

        subprocess.run([f"{GS}/python", "/root/train_furniture.py", str(iters), str(cap), str(int(every))], check=True)
        return pickle.loads(Path("/tmp/out.pkl").read_bytes())

    @app.local_entrypoint()
    def main():
        r = train.remote(ITERS, CAP, ALL)
        (SCRATCH / f"{NAME}_splats.npz").write_bytes(r["npz"])
        (SCRATCH / f"{NAME}_report.json").write_text(json.dumps(r["report"]))
        t = SCRATCH / f"{NAME}_test"
        t.mkdir(exist_ok=True)
        for f, b in r["pics"].items():
            (t / f).write_bytes(b)
        print({k: v for k, v in r["report"].items() if k not in ("log", "test")})


def work(iters: int, cap: int, every: bool = False) -> dict:
    import numpy as np
    import torch
    import torch.nn.functional as F
    from PIL import Image
    from scipy.spatial import cKDTree
    from gsplat import rasterization
    from gsplat.strategy import MCMCStrategy

    t0 = time.time()
    d = Path("/data")
    meta = json.loads((d / "cameras.json").read_text())
    cams, off = meta["frames"], np.array(meta["roomOffset"])
    D = np.load(d / "depths.npy", mmap_mode="r")
    n_cam = len(cams)
    test = {i for i in range(4, n_cam, 16) if cams[i]["file"].startswith("geo")}      # (the big photos are too few to spare)
    train_ids = [i for i in range(n_cam) if every or i not in test]
    imgs, Ks, c2w = [], [], []
    for f in cams:
        im = Image.open(d / "images" / f["file"]).convert("RGB")
        imgs.append(torch.from_numpy(np.asarray(im).copy()))
        fx, fy, cx, cy = f["K"]
        Ks.append([[fx, 0, cx], [0, fy, cy], [0, 0, 1]])
        m = np.array(f["c2w"], np.float64)
        m[:3, 3] -= off
        c2w.append(m)
    imgs = [im.cuda() for im in imgs]
    Ks = torch.tensor(np.array(Ks), dtype=torch.float32).cuda()
    c2w = np.array(c2w)
    w2c0 = torch.tensor(np.linalg.inv(c2w), dtype=torch.float32).cuda()
    depths = torch.from_numpy(np.asarray(D, dtype=np.float32)).cuda()
    # depth is only trusted away from its own edges
    lg = torch.log(depths.clamp(0.05, 50))[:, None]
    edge = (F.max_pool2d(lg, 5, 1, 2) + F.max_pool2d(-lg, 5, 1, 2))[:, 0]
    trust = (edge < 0.08) & (depths > 0.15) & (depths < 8)

    # how often each photo is shown: by how few others see the same places (30 cm cubes), so a corner with ten photos
    # is learnt as well as the desk with ninety
    rng = np.random.default_rng(0)
    seen, cells = {}, {}
    for i in train_ids:
        z = depths[i, ::12, ::12].cpu().numpy()
        h, w = z.shape
        H, W = imgs[i].shape[:2]
        v, u = np.mgrid[0:h, 0:w]
        K = Ks[i].cpu().numpy()
        X = np.stack([((u + 0.5) * W / w - K[0, 2]) / K[0, 0] * z, ((v + 0.5) * H / h - K[1, 2]) / K[1, 1] * z, z], -1).reshape(-1, 3)
        cells[i] = [tuple(c) for c in np.floor((X @ c2w[i][:3, :3].T + c2w[i][:3, 3]) / 0.3).astype(int)]
        for c in set(cells[i]):
            seen[c] = seen.get(c, 0) + 1
    often = np.array([np.mean([1 / seen[c] for c in cells[i]]) for i in train_ids])
    often = np.clip(often / np.median(often), 0.5, 6)
    often /= often.sum()

    # starting points: the measured depths of the training photos, more from the seldom seen places
    P, C = [], []
    for i, share in zip(train_ids, often):
        per = int(600000 * share)
        z = depths[i].cpu().numpy()
        h, w = z.shape
        ok = np.flatnonzero(trust[i].cpu().numpy())
        if len(ok) < 100:
            continue
        s = rng.choice(ok, min(per, len(ok)), replace=False)
        v, u = np.divmod(s, w)
        H, W = imgs[i].shape[:2]
        U, V = (u + 0.5) * W / w, (v + 0.5) * H / h
        K = Ks[i].cpu().numpy()
        zz = z.ravel()[s]
        X = np.stack([(U - K[0, 2]) / K[0, 0] * zz, (V - K[1, 2]) / K[1, 1] * zz, zz], 1)
        P.append(X @ c2w[i][:3, :3].T + c2w[i][:3, 3])
        C.append(imgs[i].cpu().numpy()[V.astype(int).clip(0, H - 1), U.astype(int).clip(0, W - 1)] / 255.0)
    P, C = np.concatenate(P).astype(np.float32), np.concatenate(C).astype(np.float32)
    dist, _ = cKDTree(P).query(P, k=4, workers=-1)
    scale0 = np.log(np.clip(dist[:, 1:].mean(1), 1e-3, 0.05))
    n = len(P)
    C0 = 0.28209479177387814
    params = torch.nn.ParameterDict({
        "means": torch.nn.Parameter(torch.from_numpy(P)),
        "scales": torch.nn.Parameter(torch.from_numpy(np.repeat(scale0[:, None], 3, 1)).float()),
        "quats": torch.nn.Parameter(torch.tensor([[1.0, 0, 0, 0]]).repeat(n, 1)),
        "opacities": torch.nn.Parameter(torch.logit(torch.full((n,), 0.5))),
        "sh0": torch.nn.Parameter(torch.from_numpy((C - 0.5) / C0)[:, None, :].float()),
        "shN": torch.nn.Parameter(torch.zeros(n, 3, 3)),
    }).cuda()
    scene = 3.0
    lrs = {"means": 1.6e-4 * scene, "scales": 5e-3, "quats": 1e-3, "opacities": 5e-2, "sh0": 2.5e-3, "shN": 2.5e-3 / 20}
    opts = {k: torch.optim.Adam([{"params": params[k], "lr": lr, "name": k}], eps=1e-15) for k, lr in lrs.items()}
    strategy = MCMCStrategy(cap_max=cap, refine_stop_iter=int(iters * 0.8), verbose=False)
    strategy.check_sanity(params, opts)
    state = strategy.initialize_state()

    pose = torch.nn.Embedding(n_cam, 6, sparse=True).cuda()      # turn (rad), shift (m)
    tone = torch.nn.Embedding(n_cam, 6, sparse=True).cuda()      # log gain, offset per colour
    dscale = torch.nn.Embedding(n_cam, 1, sparse=True).cuda()    # log scale of the photo's depth
    for e in (pose, tone, dscale):
        torch.nn.init.zeros_(e.weight)
    cam_opt = torch.optim.SparseAdam([{"params": pose.parameters(), "lr": 2e-4}, {"params": tone.parameters(), "lr": 2e-3}, {"params": dscale.parameters(), "lr": 1e-3}])
    decay = 0.01 ** (1.0 / iters)
    scheds = [torch.optim.lr_scheduler.ExponentialLR(opts["means"], gamma=decay), torch.optim.lr_scheduler.ExponentialLR(cam_opt, gamma=0.05 ** (1.0 / iters))]

    def view(i, p):
        o = torch.zeros_like(p[0])
        W = torch.stack([torch.stack([o, -p[2], p[1]]), torch.stack([p[2], o, -p[0]]), torch.stack([-p[1], p[0], o])])
        M = torch.eye(4, device=p.device)
        M = torch.cat([torch.cat([torch.matrix_exp(W), p[3:, None]], 1), M[3:]], 0)
        return M @ w2c0[i]

    def draw(vm, K, w, h, deg=1):
        return rasterization(params["means"], F.normalize(params["quats"], dim=-1), torch.exp(params["scales"]),
                             torch.sigmoid(params["opacities"]), torch.cat([params["sh0"], params["shN"]], 1), vm[None], K[None], w, h,
                             sh_degree=deg, packed=False, render_mode="RGB+ED", rasterize_mode="antialiased")

    g = torch.exp(-(torch.arange(11).float() - 5) ** 2 / (2 * 1.5 ** 2)).cuda()
    g = (g / g.sum())
    win = (g[:, None] * g[None])[None, None].repeat(3, 1, 1, 1)

    def ssim(a, b):
        a, b = a.permute(2, 0, 1)[None], b.permute(2, 0, 1)[None]
        f = lambda x: F.conv2d(x, win, padding=5, groups=3)
        ma, mb = f(a), f(b)
        va, vb, cab = f(a * a) - ma * ma, f(b * b) - mb * mb, f(a * b) - ma * mb
        return (((2 * ma * mb + 1e-4) * (2 * cab + 9e-4)) / ((ma * ma + mb * mb + 1e-4) * (va + vb + 9e-4))).mean()

    log = []
    for step in range(iters):
        i = int(rng.choice(train_ids, p=often))
        gt = imgs[i].float() / 255.0
        h, w = gt.shape[:2]
        ti = torch.tensor(i, device="cuda")
        p, tn = pose(ti), tone(ti)
        out, alpha, info = draw(view(i, p), Ks[i], w, h, 0 if step < 2000 else 1)
        rgb = out[0, ..., :3] * torch.exp(tn[:3]) + tn[3:]
        strategy.step_pre_backward(params, opts, state, step, info)
        loss = 0.8 * (rgb - gt).abs().mean() + 0.2 * (1 - ssim(rgb, gt))
        wd = 0.2 * (0.25 if every else 0.05) ** (step / iters)      # (few photos: the measured depth holds the shape longer)
        dh, dw = depths.shape[1:]
        zd = F.interpolate(out[0, ..., 3][None, None], (dh, dw), mode="area")[0, 0].clamp(0.05, 50)
        m = trust[i]
        loss = loss + wd * (torch.log(zd) - lg[i, 0] - dscale(ti)[0]).abs()[m].mean().nan_to_num()
        # only what this photo shows is thinned out: Adam turns even a tiny steady pull into full steps, which would
        # fade away whatever few photos see
        vis = (info["radii"].reshape(-1, len(params["means"])) > 0).any(0)
        size = torch.exp(params["scales"][vis])
        loss = loss + (0.01 * torch.sigmoid(params["opacities"][vis]).sum() + 0.01 * size.mean(1).sum()) / len(params["means"])
        # no long needles (they show as hairs from any side the photos did not take), nothing bigger than a hand's width
        top2 = size.topk(2, dim=1).values
        loss = loss + 0.02 * (top2[:, 0] / top2[:, 1].clamp(min=1e-4) - 5).clamp(0, 20).mean() + 0.5 * (size - 0.12).clamp(min=0).mean()
        loss = loss + 1e-3 * (tn ** 2).sum() + 1e-2 * (dscale(ti) ** 2).sum()
        loss.backward()
        for o in opts.values():
            o.step()
            o.zero_grad(set_to_none=True)
        cam_opt.step()
        cam_opt.zero_grad(set_to_none=True)
        for s in scheds:
            s.step()
        strategy.step_post_backward(params, opts, state, step, info, lr=scheds[0].get_last_lr()[0])
        if step % 1000 == 0:
            log.append([step, round(loss.item(), 4), len(params["means"]), round(time.time() - t0)])
            print(log[-1], flush=True)

    # judged on the photos kept out: their camera and brightness are fitted, the splats are not touched
    for q in params.values():
        q.requires_grad_(False)
    pics, res = {}, []
    for i in sorted(test):
        gt = imgs[i].float() / 255.0
        h, w = gt.shape[:2]
        p = torch.zeros(6, device="cuda", requires_grad=True)
        tn = torch.zeros(6, device="cuda", requires_grad=True)
        o = torch.optim.Adam([{"params": [p], "lr": 1e-3}, {"params": [tn], "lr": 5e-3}])
        for k in range(120):
            out, _, _ = draw(view(i, p), Ks[i], w, h)
            ((out[0, ..., :3] * torch.exp(tn[:3]) + tn[3:] - gt).abs().mean()).backward()
            o.step()
            o.zero_grad()
        with torch.no_grad():
            out, _, _ = draw(view(i, p), Ks[i], w, h)
            rgb = (out[0, ..., :3] * torch.exp(tn[:3]) + tn[3:]).clamp(0, 1)
            res.append({"file": cams[i]["file"], "psnr": round(float(-10 * torch.log10(((rgb - gt) ** 2).mean())), 2), "ssim": round(float(ssim(rgb, gt)), 3), "w2c": view(i, p).cpu().numpy().tolist()})
            both = (torch.cat([gt, rgb], 1) * 255).byte().cpu().numpy()
        b = io.BytesIO()
        Image.fromarray(both).save(b, "JPEG", quality=90)
        pics[cams[i]["file"]] = b.getvalue()

    with torch.no_grad():
        keep = torch.sigmoid(params["opacities"]) > 0.02
        a = {k: v[keep].cpu().numpy().astype(np.float32 if k == "means" else np.float16) for k, v in params.items()}
        a["pose"], a["tone"] = pose.weight.cpu().numpy(), tone.weight.cpu().numpy()
        a["w2c"] = np.stack([view(i, pose.weight[i]).cpu().numpy() for i in range(n_cam)])
    b = io.BytesIO()
    np.savez_compressed(b, **a)
    sh = np.linalg.norm(a["pose"][train_ids][:, 3:], axis=1)
    return {"npz": b.getvalue(), "pics": pics, "report": {"seconds": round(time.time() - t0), "splats": int(keep.sum()), "log": log, "test": res,
            "psnr": round(float(np.mean([r["psnr"] for r in res])), 2), "ssim": round(float(np.mean([r["ssim"] for r in res])), 3),
            "camera_shift_cm": [round(float(np.percentile(sh, q)) * 100, 2) for q in (50, 90, 100)]}}


if __name__ == "__main__" and not modal:
    import pickle
    Path("/tmp/out.pkl").write_bytes(pickle.dumps(work(int(sys.argv[1]), int(sys.argv[2]), sys.argv[3:] == ["1"])))
