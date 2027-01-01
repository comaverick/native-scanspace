"""One scan's furniture as Gaussian splats, from all its photos, held to the measured depths, with each photo's camera and
brightness corrected on the way. What counts is the furniture (everything that stands clear of the walls, floor and
ceiling): the rest is only learnt as far as it is the background of it. With `sides` it also learns from views no photo
took (round the side, closer), made from the measured depths of all photos: without them a piece is only right from where
the photos were and falls apart into hairs elsewhere.
Run by the worker (crisp_train in modal_app.py); `crisptest` there runs it on a scan of this laptop.
usage: train_furniture.py <folder of crisp.py's pack_inputs> <out.pkl> [settings as JSON, see SETTINGS]
Writes {npz: the splats (room frame), report, pics: photo | splats}."""
import io
import json
import sys
import time
from pathlib import Path

SETTINGS = {
    "iters": 20000,      # 10000 is visibly softer from the side; 30000 of the whole room is no sharper than this
    "cap": 600000,       # most splats; about half end up in the phone's file
    "focus": True,       # the furniture first (needs the room's outline)
    "sides": True,       # the views no photo took, too: cleaner edges from the side, hardly softer from where the photos were
    "every": False,      # learn from every photo: for a room with few. Without it every 16th shape photo is kept out to judge by
    "judge": True,       # how close to the photos kept out it comes, and pictures of it
}
REST = 0.12              # what a pixel of wall, floor or ceiling counts beside one of furniture


def work(d: Path, iters: int, cap: int, focus: bool, sides: bool, every: bool, judge: bool) -> dict:
    import numpy as np
    import torch
    import torch.nn.functional as F
    from PIL import Image
    from scipy.spatial import cKDTree
    from gsplat import rasterization
    from gsplat.strategy import MCMCStrategy

    t0 = time.time()
    meta = json.loads((d / "cameras.json").read_text())
    cams, off = meta["frames"], np.array(meta["roomOffset"])
    D = np.load(d / "depths.npy", mmap_mode="r")
    n_cam = len(cams)
    test = {i for i in range(4, n_cam, 16) if cams[i]["file"].startswith("geo")} if judge else set()      # (the big photos are too few to spare)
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

    # which pixels show furniture: what stands clear of the walls, the floor and the ceiling
    room = meta.get("room") or {}
    focus = focus and len(room.get("outline") or []) > 2
    inside = torch.ones_like(trust)
    if focus:
        line = torch.tensor(room["outline"], dtype=torch.float32).cuda()
        ahead = torch.roll(line, -1, 0)
        for i in range(n_cam):
            H, W = imgs[i].shape[:2]
            dh, dw = depths.shape[1:]
            v, u = torch.meshgrid((torch.arange(dh, device="cuda") + 0.5) * H / dh, (torch.arange(dw, device="cuda") + 0.5) * W / dw, indexing="ij")
            z = depths[i]
            X = torch.stack([(u - Ks[i][0, 2]) / Ks[i][0, 0] * z, (v - Ks[i][1, 2]) / Ks[i][1, 1] * z, z], -1)
            back = torch.linalg.inv(w2c0[i])
            X = X @ back[:3, :3].T + back[:3, 3]
            at = X[..., [0, 2]][..., None, :]
            along = ahead - line
            t = (((at - line) * along).sum(-1) / (along ** 2).sum(-1)).clamp(0, 1)
            wall = (at - line - t[..., None] * along).norm(dim=-1).amin(-1)
            cross = (line[:, 1] > at[..., 1]) != (ahead[:, 1] > at[..., 1])
            odd = (cross & (at[..., 0] < (ahead[:, 0] - line[:, 0]) * (at[..., 1] - line[:, 1]) / (ahead[:, 1] - line[:, 1] + 1e-9) + line[:, 0])).sum(-1) % 2
            inside[i] = (odd == 1) & (wall > 0.1) & (X[..., 1] > 0.05) & (X[..., 1] < room["ceiling"] - 0.15) & (z > 0.15) & (z < 8)
    shown = inside.float().mean((1, 2)).cpu().numpy()
    # (and a rim round it: its edges are learnt against what is behind them)
    near = F.max_pool2d(inside[:, None].float(), 9, 1, 4)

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
    if focus:      # a photo of nothing but wall is hardly needed
        often *= np.clip(shown[train_ids] / 0.3, 0.15, 1)
    often /= often.sum()

    # starting points: the measured depths of the training photos, more from the seldom seen places
    P, C = [], []
    for i, share in zip(train_ids, often):
        per = int(min(600000, 0.75 * cap) * share)
        z = depths[i].cpu().numpy()
        h, w = z.shape
        ok = np.flatnonzero(trust[i].cpu().numpy())
        if len(ok) < 100:
            continue
        pick = np.where(inside[i].cpu().numpy().ravel()[ok], 1.0, REST if focus else 1.0)
        s = rng.choice(ok, min(per, len(ok)), replace=False, p=pick / pick.sum())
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

    def ssim(a, b, weight=None):
        a, b = a.permute(2, 0, 1)[None], b.permute(2, 0, 1)[None]
        f = lambda x: F.conv2d(x, win, padding=5, groups=3)
        ma, mb = f(a), f(b)
        va, vb, cab = f(a * a) - ma * ma, f(b * b) - mb * mb, f(a * b) - ma * mb
        m = ((2 * ma * mb + 1e-4) * (2 * cab + 9e-4)) / ((ma * ma + mb * mb + 1e-4) * (va + vb + 9e-4))
        return m.mean() if weight is None else (m * weight).sum() / weight.sum() / 3

    def counts(i, h, w):      # what each pixel of a photo counts
        return REST + (1 - REST) * F.interpolate(near[i:i + 1], (h, w), mode="nearest")[0, 0] if focus else torch.ones(h, w, device="cuda")

    def canonical(i):      # a photo's depth-sized colours, without its own brightness
        c = F.interpolate(imgs[i].float().permute(2, 0, 1)[None] / 255.0, depths.shape[1:], mode="area")[0].permute(1, 2, 0)
        return ((c - tone.weight[i, 3:]) / torch.exp(tone.weight[i, :3])).clamp(0, 1)

    @torch.no_grad()
    def measured():
        """All photos' measured points in the room: place, way they face, colour, weight (near ones are finer)."""
        dh, dw = depths.shape[1:]
        v, u = torch.meshgrid(torch.arange(dh, device="cuda") + 0.5, torch.arange(dw, device="cuda") + 0.5, indexing="ij")
        out = []
        for i in train_ids:
            H, W = imgs[i].shape[:2]
            z = depths[i] * torch.exp(dscale.weight[i, 0])
            K = Ks[i]
            X = torch.stack([(u * W / dw - K[0, 2]) / K[0, 0] * z, (v * H / dh - K[1, 2]) / K[1, 1] * z, z], -1)
            N = torch.zeros_like(X)
            N[1:-1, 1:-1] = F.normalize(torch.cross(X[2:, 1:-1] - X[:-2, 1:-1], X[1:-1, 2:] - X[1:-1, :-2], dim=-1), dim=-1)
            N = torch.where(((N * X).sum(-1) > 0)[..., None], -N, N)      # (towards the photo's camera)
            back = torch.linalg.inv(view(i, pose.weight[i]))
            ok = trust[i] & (z < 6) & (N.abs().sum(-1) > 0)
            X, N = X[ok] @ back[:3, :3].T + back[:3, 3], N[ok] @ back[:3, :3].T
            out.append((X, N, canonical(i)[ok], 1 / z[ok] ** 2, torch.full((len(X),), i, device="cuda")))
        X, N, C_, w_, who = (torch.cat(t) for t in zip(*out))
        # a point only one photo puts there is a slip of its depth, unless hardly any other photo looked that way
        def photos_at(size):
            c = torch.floor(X / size).long() + 2000
            key = (c[:, 0] * 4001 + c[:, 1]) * 4001 + c[:, 2]
            cell, at = torch.unique(key, return_inverse=True)
            pair = torch.unique(at * n_cam + who)
            return torch.bincount(pair // n_cam, minlength=len(cell))[at]
        ok = (photos_at(0.04) >= 2) | (photos_at(0.3) <= 2)
        return X[ok], N[ok], C_[ok], w_[ok]

    eyes0 = torch.tensor(c2w[:, :3, 3], dtype=torch.float32).cuda()
    def seen_from(points, eye, R_, K, tw, th, wide):
        """The nearest of the points in each pixel: colour, distance, whether it is known."""
        X, N, C_, w_ = points
        Y = (X - eye) @ R_.T
        f = torch.nonzero(Y[:, 2] > 0.1)[:, 0]
        Y = Y[f]
        px, py = (Y[:, 0] / Y[:, 2] * K[0, 0] + K[0, 2]).floor().long(), (Y[:, 1] / Y[:, 2] * K[1, 1] + K[1, 2]).floor().long()
        ok = (px >= 0) & (px < tw) & (py >= 0) & (py < th)
        f, Y, cell = f[ok], Y[ok], (py * tw + px)[ok]
        first = torch.full((th * tw,), 1e3, device="cuda").scatter_reduce(0, cell, Y[:, 2], "amin")
        # (points are sparse from close by: what is in front hides its neighbours too)
        first = -F.max_pool2d(-first.view(1, 1, th, tw), wide, 1, wide // 2).view(-1)
        ok = Y[:, 2] < first[cell] * 1.03 + 0.01
        f, Y, cell = f[ok], Y[ok], cell[ok]
        faces = (N[f] * F.normalize(eye - X[f], dim=1)).sum(1) > 0.1
        add = lambda q: torch.zeros((th * tw,) + q.shape[1:], device="cuda").index_add_(0, cell, q)
        good = w_[f] * faces
        all_, sum_ = add(w_[f]), add(good)
        m = (add(faces.float()) >= 2) & (sum_ > 0.8 * all_)      # (what is seen from its back is not known)
        return add(C_[f] * good[:, None]) / sum_.clamp(min=1e-6)[:, None], add(Y[:, 2] * good) / sum_.clamp(min=1e-6), m

    @torch.no_grad()
    def unseen_view(i, cloud, tries=6):
        """What there is to see from where no photo was taken: photo i's camera swung round something it looks at, and nearer."""
        H, W = imgs[i].shape[:2]
        th, tw = (320, 240) if H >= W else (240, 320)
        K = Ks[i] * torch.tensor([[tw / W], [th / H], [1.0]], device="cuda")
        cam = torch.linalg.inv(view(i, pose.weight[i]))
        dh, dw = depths.shape[1:]
        for _ in range(tries):
            a, b, near = np.radians(rng.uniform(-75, 75)), np.radians(rng.uniform(-20, 30)), rng.uniform(0.4, 1.1)
            y, x = int(rng.uniform(0.2, 0.8) * dh), int(rng.uniform(0.2, 0.8) * dw)
            if not trust[i, y, x]:
                continue
            z = depths[i, y, x] * torch.exp(dscale.weight[i, 0])
            at = torch.stack([((x + 0.5) * W / dw - Ks[i][0, 2]) / Ks[i][0, 0] * z, ((y + 0.5) * H / dh - Ks[i][1, 2]) / Ks[i][1, 1] * z, z])
            at = cam[:3, :3] @ at + cam[:3, 3]
            side = F.normalize(cam[:3, 0] * torch.tensor([1.0, 0, 1.0], device="cuda"), dim=0)
            o = torch.zeros((), device="cuda")
            cross = lambda k: torch.stack([torch.stack([o, -k[2], k[1]]), torch.stack([k[2], o, -k[0]]), torch.stack([-k[1], k[0], o])])
            turn = torch.matrix_exp(cross(torch.tensor([0.0, 1.0, 0.0], device="cuda")) * a) @ torch.matrix_exp(cross(side) * b)
            eye = at + near * (turn @ (cam[:3, 3] - at))
            # where one can stand: near where some photo was taken, and not behind what this photo shows
            if (eyes0 - eye).norm(dim=1).min() > 1.0 or not 0.4 < eye[1] < 2.1:
                continue
            e = cam[:3, :3].T @ (eye - cam[:3, 3])
            if e[2] > 0.05:
                eu, ev = ((e[0] / e[2] * Ks[i][0, 0] + Ks[i][0, 2]) * dw / W).long(), ((e[1] / e[2] * Ks[i][1, 1] + Ks[i][1, 2]) * dh / H).long()
                if 0 <= eu < dw and 0 <= ev < dh and e[2] > depths[i, ev, eu] - 0.15:
                    continue
            R_ = (turn @ cam[:3, :3]).T
            wide = 5 if near > 0.7 else 9
            rgb, far, m = seen_from(cloud, eye, R_, K, tw, th, wide)
            if m.float().mean() < 0.25 or far[m].median() < 0.3:
                continue
            vm = torch.eye(4, device="cuda")
            vm[:3, :3], vm[:3, 3] = R_, -R_ @ eye
            return vm, K, tw, th, rgb.view(th, tw, 3), far.view(th, tw), m.view(th, tw)
        return None

    def draw_unseen(t):
        vm, K, tw, th = t[:4]
        out, _, _ = draw(vm, K * torch.tensor([[2.0], [2.0], [1.0]], device="cuda"), tw * 2, th * 2)
        return F.avg_pool2d(out[0].permute(2, 0, 1)[None], 2)[0].permute(1, 2, 0)

    log = []
    cloud, unseen_loss, made = None, 0.0, 0
    renew = {int(iters * q) for q in (0.1, 0.3, 0.6)}      # (cameras and brightness settle on the way)
    for step in range(iters):
        if sides and step in renew:
            cloud = None
            cloud = measured()
            print("measured points", len(cloud[0]), round(time.time() - t0), flush=True)
        i = int(rng.choice(train_ids, p=often))
        gt = imgs[i].float() / 255.0
        h, w = gt.shape[:2]
        ti = torch.tensor(i, device="cuda")
        p, tn = pose(ti), tone(ti)
        out, alpha, info = draw(view(i, p), Ks[i], w, h, 0 if step < 2000 else 1)
        rgb = out[0, ..., :3] * torch.exp(tn[:3]) + tn[3:]
        strategy.step_pre_backward(params, opts, state, step, info)
        q = counts(i, h, w)
        loss = 0.8 * ((rgb - gt).abs().mean(-1) * q).sum() / q.sum() + 0.2 * (1 - ssim(rgb, gt, q))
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
        most, big = (3, 0.08) if sides else (5, 0.12)
        loss = loss + 0.02 * (top2[:, 0] / top2[:, 1].clamp(min=1e-4) - most).clamp(0, 20).mean() + 0.5 * (size - big).clamp(min=0).mean()
        t = unseen_view(i, cloud) if cloud is not None and step % 2 else None
        if t is not None:
            got, want, far, m2 = draw_unseen(t), *t[4:]
            lv = (got[..., :3] - want).abs()[m2].mean() + 0.1 * (torch.log(got[..., 3].clamp(0.05, 50)) - torch.log(far.clamp(min=0.05))).abs()[m2].mean()
            loss = loss + 0.4 * lv
            unseen_loss, made = 0.99 * unseen_loss + 0.01 * lv.item(), made + 1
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
            log.append([step, round(loss.item(), 4), len(params["means"]), round(time.time() - t0), round(unseen_loss, 4), made])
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
            own = F.interpolate(inside[i][None, None].float(), (h, w), mode="nearest")[0, 0]      # (its furniture alone)
            res.append({"file": cams[i]["file"], "psnr": round(float(-10 * torch.log10(((rgb - gt) ** 2).mean())), 2), "ssim": round(float(ssim(rgb, gt)), 3),
                        "share": round(float(own.mean()), 3), "psnrOwn": round(float(-10 * torch.log10((((rgb - gt) ** 2).mean(-1) * own).sum() / own.sum().clamp(min=1) + 1e-9)), 2),
                        "ssimOwn": round(float(ssim(rgb, gt, own + 1e-6)), 3), "w2c": view(i, p).cpu().numpy().tolist()})
            both = (torch.cat([gt, rgb], 1) * 255).byte().cpu().numpy()
        b = io.BytesIO()
        Image.fromarray(both).save(b, "JPEG", quality=90)
        pics[cams[i]["file"]] = b.getvalue()

    if judge and cloud is not None:      # to look at: what the measured points show | the splats, from where no photo was taken
        rng = np.random.default_rng(1)
        for k in range(16):
            t = unseen_view(int(rng.choice(train_ids)), cloud, 40)
            if t is None:
                continue
            with torch.no_grad():
                got = draw_unseen(t)[..., :3].clamp(0, 1)
            b = io.BytesIO()
            Image.fromarray((torch.cat([t[4] * t[6][..., None], got], 1).clamp(0, 1) * 255).byte().cpu().numpy()).save(b, "JPEG", quality=90)
            pics[f"unseen_{k}.jpg"] = b.getvalue()

    with torch.no_grad():
        keep = torch.sigmoid(params["opacities"]) > 0.02
        a = {k: v[keep].cpu().numpy().astype(np.float32 if k == "means" else np.float16) for k, v in params.items()}
        a["pose"], a["tone"] = pose.weight.cpu().numpy(), tone.weight.cpu().numpy()
        a["w2c"] = np.stack([view(i, pose.weight[i]).cpu().numpy() for i in range(n_cam)])
    b = io.BytesIO()
    np.savez_compressed(b, **a)
    sh = np.linalg.norm(a["pose"][train_ids][:, 3:], axis=1)
    mean = lambda key: round(float(np.mean([r[key] for r in res if r["share"] > 0.1] or [0])), 3)
    return {"npz": b.getvalue(), "pics": pics, "report": {"seconds": round(time.time() - t0), "splats": int(keep.sum()), "log": log, "test": res,
            "photos": n_cam, "furniture": round(float(shown.mean()), 3), "psnr": mean("psnr"), "ssim": mean("ssim"), "psnrOwn": mean("psnrOwn"), "ssimOwn": mean("ssimOwn"),
            "camera_shift_cm": [round(float(np.percentile(sh, q)) * 100, 2) for q in (50, 90, 100)]}}


if __name__ == "__main__":
    import pickle
    Path(sys.argv[2]).write_bytes(pickle.dumps(work(Path(sys.argv[1]), **{**SETTINGS, **json.loads(sys.argv[3] if len(sys.argv) > 3 else "{}")})))
