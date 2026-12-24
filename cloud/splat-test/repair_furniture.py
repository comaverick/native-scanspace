"""Furniture splats, the sides no photo shows (not part of the worker): takes train_furniture.py's splats, looks at every
piece from all round, and where the photos do not cover that side lets an image model (Difix, which cleans up pictures of
splats with a real photo beside it) repair the picture; the splats then learn from it. What photos do show is left to the
photos: a repaired picture counts, pixel by pixel, only as far as photos do not cover that spot from that side. It works
outwards, from sides nearly covered to those not covered at all, so each repair starts from the one before.
Nothing here is set for one room: the pieces come from piece_places.mjs, the sides from the photos' own coverage.
Difix's licence allows research and evaluation only.
Input: <SPLAT_SCRATCH>/<SPLAT_NAME> (prep.py's folder), SPLAT_NPZ, SPLAT_REPORT (train_furniture.py's), SPLAT_PIECES.
Writes to SPLAT_OUT: splats.npz, splats_sides_only.npz (without the backs), report.json, pics/*.jpg. SPLAT_LOOK=1: only the pictures, before and after repair
(2: only those of the backs)."""
import io
import json
import os
import sys
import time
from pathlib import Path

try:
    import modal
except (ImportError, RuntimeError):
    modal = None

DIFIX = "d4830559772a5795c9d136302c5b197d6418d3fb"
PIPE = "https://raw.githubusercontent.com/nv-tlabs/Difix3D/c76edc595586e16732c91ddee82f3a6d83a8a9cc/src/pipeline_difix.py"

if modal:
    env = os.environ.get
    SCRATCH, NAME, OUT = Path(env("SPLAT_SCRATCH", ".")), env("SPLAT_NAME", "d9ea"), Path(env("SPLAT_OUT", "repair_out"))
    LOOK = int(env("SPLAT_LOOK", "0"))
    STEPS = int(env("SPLAT_STEPS", "2000"))
    app = modal.App("scanspace-splat-repair")
    GS = "/opt/gs/bin"
    image = (
        modal.Image.from_registry("nvidia/cuda:12.1.1-devel-ubuntu22.04", add_python="3.11")
        .apt_install("python3.10-venv", "ninja-build", "build-essential", "curl")
        .run_commands("/usr/bin/python3.10 -m venv /opt/gs", f"{GS}/pip install torch==2.4.0 'numpy<2' pillow scipy ninja",
                      f"{GS}/pip install gsplat==1.4.0+pt24cu121 --extra-index-url https://docs.gsplat.studio/whl/pt24cu121")
        .run_commands(f"{GS}/pip install torchvision==0.19.0 diffusers==0.25.1 transformers==4.38.0 huggingface-hub==0.25.1 peft==0.9.0 accelerate==0.27.2 einops lpips",
                      f"mkdir -p /root && curl -sfL {PIPE} -o /root/pipeline_difix.py",
                      f"{GS}/python -c \"from huggingface_hub import snapshot_download as s; s('nvidia/difix_ref', revision='{DIFIX}'); import lpips; lpips.LPIPS(net='vgg')\"")
        .add_local_file(__file__, "/root/repair_furniture.py")
    )
    if (SCRATCH / NAME).exists():
        image = image.add_local_dir(str(SCRATCH / NAME), "/data")

    @app.function(image=image, gpu=env("SPLAT_GPU", "A100-40GB"), cpu=4.0, memory=24576, timeout=2700)
    def repair(npz: bytes, report: bytes, pieces: bytes, steps: int, look: int) -> dict:
        import pickle
        import subprocess

        for f, b in (("splats.npz", npz), ("report.json", report), ("pieces.json", pieces)):
            Path("/tmp/" + f).write_bytes(b)
        subprocess.run([f"{GS}/python", "/root/repair_furniture.py", str(steps), str(int(look))], check=True)
        return pickle.loads(Path("/tmp/out.pkl").read_bytes())

    @app.local_entrypoint()
    def main():
        r = repair.remote(*(Path(env(k)).read_bytes() for k in ("SPLAT_NPZ", "SPLAT_REPORT", "SPLAT_PIECES")), STEPS, LOOK)
        (OUT / "pics").mkdir(parents=True, exist_ok=True)
        if r["npz"]:
            (OUT / "splats.npz").write_bytes(r["npz"])
            (OUT / "splats_sides_only.npz").write_bytes(r["sides_only"])
        (OUT / "report.json").write_text(json.dumps(r["report"]))
        for f, b in r["pics"].items():
            (OUT / "pics" / f).write_bytes(b)
        print({k: v for k, v in r["report"].items() if k not in ("log", "views")})


W, H = 576, 768      # a repaired picture (the model's own size is about this)
# rounds: how badly covered a side may be, at worst. The first ones lean on what photos show just beside it
ROUNDS = (0.5, 0.25, 0.0, 0.0)
PER_PIECE = 10       # new sides a piece gets each round
COVERED = 0.85       # from here on a side needs no repair
PLAIN = 0.55         # the grey behind a piece looked at on its own


def work(steps: int, look: int) -> dict:
    import numpy as np
    import torch
    import torch.nn.functional as F
    from PIL import Image
    from gsplat import rasterization
    from gsplat.strategy import MCMCStrategy

    t0 = time.time()
    rng = np.random.default_rng(0)
    d = Path("/data")
    cams = json.loads((d / "cameras.json").read_text())["frames"]
    room = json.loads(Path("/tmp/pieces.json").read_text())
    old = json.loads(Path("/tmp/report.json").read_text())
    a = np.load("/tmp/splats.npz")
    kept_out = {t["file"]: t["w2c"] for t in old["test"]}
    w2c = np.array(a["w2c"], np.float32)
    # (a room with few photos was trained on all of them, SPLAT_ALL: then none is kept out here either)
    every = any(np.abs(a["pose"][i]).max() > 0 for i, f in enumerate(cams) if f["file"] in kept_out)
    for i, f in enumerate(cams):
        if f["file"] in kept_out and not every:
            w2c[i] = np.array(kept_out[f["file"]], np.float32)
    w2c = torch.tensor(w2c).cuda()
    eyes = torch.linalg.inv(w2c)[:, :3, 3]
    test = [i for i, f in enumerate(cams) if f["file"] in kept_out]
    train = [i for i in range(len(cams)) if every or i not in test]
    imgs = [torch.from_numpy(np.asarray(Image.open(d / "images" / f["file"]).convert("RGB")).copy()).cuda() for f in cams]
    Ks = torch.tensor([[[f["K"][0], 0, f["K"][2]], [0, f["K"][1], f["K"][3]], [0, 0, 1]] for f in cams], dtype=torch.float32).cuda()
    tone = torch.tensor(a["tone"]).float().cuda()
    depths = torch.from_numpy(np.load(d / "depths.npy").astype(np.float32)).cuda()
    params = torch.nn.ParameterDict({k: torch.nn.Parameter(torch.from_numpy(a[k].astype(np.float32))) for k in ("means", "scales", "quats", "opacities", "sh0", "shN")}).cuda()

    def draw(vm, K, w, h, only=None):
        o = torch.sigmoid(params["opacities"])
        return rasterization(params["means"], F.normalize(params["quats"], dim=-1), torch.exp(params["scales"]), o if only is None else o * only,
                             torch.cat([params["sh0"], params["shN"]], 1), vm[None], K[None], w, h, sh_degree=1, packed=False,
                             render_mode="RGB+ED", rasterize_mode="antialiased")

    # each photo's measured depth, brought to the splats' scale
    dh, dw = depths.shape[1:]
    small = torch.stack([K * torch.tensor([[dw / im.shape[1]], [dh / im.shape[0]], [1.0]], device="cuda") for K, im in zip(Ks, imgs)])
    with torch.no_grad():
        for i in range(len(cams)):
            z = draw(w2c[i], small[i], dw, dh)[0][0, ..., 3]
            ok = (z > 0.15) & (depths[i] > 0.15) & (depths[i] < 8)
            depths[i] *= torch.exp((torch.log(z[ok]) - torch.log(depths[i][ok])).median().clamp(-0.2, 0.2))

    # ---- which photos show a spot, and how well that serves someone looking at it from `eye`
    use = torch.tensor(train, device="cuda")
    measured = depths[use]
    NEAR, FAR = np.cos(np.radians(20)), np.cos(np.radians(45))

    @torch.no_grad()
    def shown(X, eye):
        """photos x points: 1 where the photo shows the point from about the same side as `eye` and near enough, 0 where not
        at all"""
        c = torch.einsum("pij,nj->pni", w2c[use, :3, :3], X) + w2c[use, None, :3, 3]
        z = c[..., 2].clamp(min=1e-3)
        u, v = c[..., 0] / z * small[use, None, 0, 0] + small[use, None, 0, 2], c[..., 1] / z * small[use, None, 1, 1] + small[use, None, 1, 2]
        ok = (c[..., 2] > 0.15) & (u >= 0) & (v >= 0) & (u < dw) & (v < dh)
        there = measured[torch.arange(len(use), device="cuda")[:, None], v.long().clamp(0, dh - 1), u.long().clamp(0, dw - 1)]
        ok &= (there - z).abs() < 0.03 + 0.03 * z
        to_eye, to_photo = eye - X, eyes[use][:, None] - X[None]
        de, dp = to_eye.norm(dim=-1), to_photo.norm(dim=-1)
        same = (to_photo * to_eye).sum(-1) / (de * dp).clamp(min=1e-6)
        return ok * ((same - FAR) / (NEAR - FAR)).clamp(0, 1) * (de / dp / 0.5).clamp(0.3, 1)

    def spots(z, vm, K):      # a drawn depth's points in the room
        h, w = z.shape
        v, u = torch.meshgrid(torch.arange(h, device="cuda") + 0.5, torch.arange(w, device="cuda") + 0.5, indexing="ij")
        c = torch.stack([(u - K[0, 2]) / K[0, 0] * z, (v - K[1, 2]) / K[1, 1] * z, z], -1).reshape(-1, 3)
        return (c - vm[:3, 3]) @ vm[:3, :3]

    poly = np.array([[p["x"], p["z"]] for p in room["polygon"]])
    def in_room(x, z, gap):
        n, inside, near = len(poly), False, 9.0
        for i in range(n):
            p, q = poly[i], poly[i - 1]
            if (p[1] > z) != (q[1] > z) and x < (q[0] - p[0]) * (z - p[1]) / (q[1] - p[1]) + p[0]:
                inside = not inside
            t = np.clip(np.dot([x - p[0], z - p[1]], q - p) / max(np.dot(q - p, q - p), 1e-9), 0, 1)
            near = min(near, np.hypot(*(p + t * (q - p) - [x, z])))
        return inside and near >= gap

    def in_piece(X, p, more=0.04):
        more = max(more, p.get("more", 0))
        c, s = np.cos(p["at"]["rotation"]), np.sin(p["at"]["rotation"])
        x, z = X[:, 0] - p["at"]["x"], X[:, 2] - p["at"]["z"]
        lx, lz = x * c - z * s, x * s + z * c
        return (lx.abs() < p["size"]["width"] / 2 + more) & (lz.abs() < p["size"]["depth"] / 2 + more) & (X[:, 1] > 0.02) & (X[:, 1] < p["size"]["height"] + more)

    outline = [(torch.tensor(poly[i - 1], dtype=torch.float32).cuda(), torch.tensor(poly[i], dtype=torch.float32).cuda()) for i in range(len(poly))]
    @torch.no_grad()
    def alone(p):
        """1 for the splats that are the piece's own: in its box, not the wall behind it, not the floor."""
        X = params["means"]
        wall = torch.full((len(X),), 9.0, device="cuda")
        for a_, b_ in outline:
            e = b_ - a_
            t = (((X[:, [0, 2]] - a_) @ e) / (e @ e)).clamp(0, 1)
            wall = torch.minimum(wall, (X[:, [0, 2]] - a_ - t[:, None] * e).norm(dim=1))
        return (in_piece(X, p, 0.02) & (wall > 0.05) & (X[:, 1] > 0.03)).float()

    def look_at(eye, at, w, h, wide=62):
        f = torch.tensor(at - eye, dtype=torch.float32)
        f = F.normalize(f, dim=0)
        r = F.normalize(torch.linalg.cross(f, torch.tensor([0.0, 1.0, 0.0])), dim=0)
        R = torch.stack([r, torch.linalg.cross(f, r), f])      # (right, down, ahead)
        vm = torch.eye(4)
        vm[:3, :3], vm[:3, 3] = R, -R @ torch.tensor(eye, dtype=torch.float32)
        k = h / 2 / np.tan(np.radians(wide / 2))
        return vm.cuda(), torch.tensor([[k, 0, w / 2], [0, k, h / 2], [0, 0, 1]], dtype=torch.float32).cuda()

    @torch.no_grad()
    def sides():
        """Every place to look at a piece from: where one can stand in the room, and how well photos cover what is seen."""
        strong = params["means"][torch.sigmoid(params["opacities"]) > 0.5]
        out = []
        for n, p in enumerate(room["pieces"]):
            pts = np.array(p["points"])
            if not p.get("crisp", True):      # drawn as its solid model: nobody would see the repair
                continue
            mid = np.array([p["at"]["x"], min(p["size"]["height"] * 0.6, 1.2), p["at"]["z"]])
            reach = 0.5 * np.hypot(p["size"]["width"], p["size"]["depth"])
            # its back and other sides nobody can stand at (a wall, other things): shown once it is moved. On its own
            own = alone(p)
            for az in np.radians(np.arange(0, 360, 30)):
                stand = mid + (reach + 0.8) * np.array([np.cos(az), 0, np.sin(az)])
                if in_room(stand[0], stand[2], 0.15):
                    continue
                for up, off in ((1.0, 0.7), (1.6, 0.9)):
                    eye = np.array([mid[0] + np.cos(az) * (reach + off), up, mid[2] + np.sin(az) * (reach + off)])
                    e = torch.tensor(eye, dtype=torch.float32).cuda()
                    vm, K = look_at(eye, mid, 72, 96)
                    pic_, there, _ = draw(vm, K, 72, 96, own)
                    on = there[0, ..., 0].reshape(-1) > 0.5
                    if on.float().mean() < 0.05:
                        continue
                    cov = (shown(spots(pic_[0, ..., 3], vm, K)[on], e).sum(0) / 2).clamp(max=1).mean().item()
                    out.append({"piece": n, "az": az, "up": up, "off": off, "eye": eye, "at": mid, "cov": cov, "share": on.float().mean().item(), "alone": True})
            for az in np.radians(np.arange(0, 360, 15)):
                for up in (0.9, 1.35, 1.7):
                    for off in (0.45, 0.8, 1.3):
                        eye = np.array([mid[0] + np.cos(az) * (reach + off), up, mid[2] + np.sin(az) * (reach + off)])
                        if not in_room(eye[0], eye[2], 0.15):
                            continue
                        e = torch.tensor(eye, dtype=torch.float32).cuda()
                        if ((strong - e).norm(dim=1) < 0.2).sum() > 30:
                            continue
                        # (aimed at a part of it, now and then: people walk up to things)
                        at = mid if rng.random() < 0.6 else 0.5 * mid + 0.5 * pts[rng.integers(len(pts))]
                        vm, K = look_at(eye, at, 72, 96)
                        z = draw(vm, K, 72, 96)[0][0, ..., 3]
                        X = spots(z, vm, K)
                        mine = in_piece(X, p)
                        if mine.float().mean() < 0.08:
                            continue
                        cov = (shown(X[mine], e).sum(0) / 2).clamp(max=1).mean().item()
                        out.append({"piece": n, "az": az, "up": up, "off": off, "eye": eye, "at": at, "cov": cov, "share": mine.float().mean().item()})
        return out

    def pick(all_, worst, taken):
        """Well spread sides of each piece that need repair, the better covered first."""
        new = []
        for n, own in [(n, own) for n in range(len(room["pieces"])) for own in (False, True)]:
            mine = [s for s in all_ if s["piece"] == n and worst <= s["cov"] < COVERED and s.get("alone", False) == own]
            have = [s for s in taken if s["piece"] == n and s.get("alone", False) == own]
            for _ in range(PER_PIECE):
                far = lambda s: min([np.linalg.norm(s["eye"] - q["eye"]) for q in have] or [1.0])
                best = max(mine, key=far, default=None)
                if best is None or far(best) < 0.25:
                    break
                have.append(best)
                new.append(best)
        return new

    from pipeline_difix import DifixPipeline
    pipe = DifixPipeline.from_pretrained("nvidia/difix_ref", revision=DIFIX, trust_remote_code=True)
    pipe.set_progress_bar_config(disable=True)
    pipe.to("cuda")

    def plain(i):      # a photo in the splats' own colours
        return ((imgs[i].float() / 255 - tone[i, 3:]) / torch.exp(tone[i, :3])).clamp(0, 1)

    pic = lambda t: Image.fromarray((t.clamp(0, 1) * 255 + 0.5).byte().cpu().numpy())
    def fix(s):
        """Draws a side, has it repaired beside the photo that shows most of it, and marks how far to believe the repair."""
        vm, K = look_at(s["eye"], s["at"], W, H)
        with torch.no_grad():
            own = alone(room["pieces"][s["piece"]]) if s.get("alone") else None
            out, there, _ = draw(vm, K, W, H, own)
            out, there = out[0], there[0, ..., 0]
            q = 8
            z = out[..., 3][q // 2 :: q, q // 2 :: q]
            Kq = K * torch.tensor([[1 / q], [1 / q], [1.0]], device="cuda")
            e = torch.tensor(s["eye"], dtype=torch.float32).cuda()
            X = spots(z, vm, Kq)
            photos = shown(X, e)
            mine = in_piece(X, room["pieces"][s["piece"]], 0.08).float()
            best = int(use[(photos * (0.2 + mine)).sum(1).argmax()])
            if (photos * (0.2 + mine)).sum() < 1:      # nothing from this side: the photo that shows most of the piece at all
                best = int(use[(eyes[use] - e).norm(dim=1).argmin()])
            cov = (photos.sum(0) / 2).clamp(max=1).view(z.shape)
            trust = (1 - cov) * (0.3 + 0.7 * mine.view(z.shape))
            trust = F.interpolate(trust[None, None], (H, W), mode="bilinear")[0, 0]
            rgb = out[..., :3]
            if own is not None:      # (round the piece there is nothing: what the model puts there does not count)
                rgb = rgb + (1 - there[..., None]) * PLAIN
                near = F.max_pool2d((there > 0.5).float()[None, None], 9, 1, 4)[0, 0]
                trust = torch.where(near > 0, trust.clamp(min=0.05), 0.3)
            ref = pic(plain(best))
            w, h = ref.size
            cut = min(w / W, h / H)
            ref = ref.crop((int((w - W * cut) / 2), int((h - H * cut) / 2), int((w + W * cut) / 2), int((h + H * cut) / 2))).resize((W, H), Image.LANCZOS)
            before = pic(rgb)
            after = pipe("remove degradation", image=before, ref_image=ref, height=H, width=W, num_inference_steps=1, timesteps=[199], guidance_scale=0.0).images[0]
        want = torch.from_numpy(np.asarray(after.convert("RGB")).copy()).cuda()
        if own is not None:
            want = torch.where(near[..., None] > 0, want, torch.tensor(int(PLAIN * 255), dtype=torch.uint8, device="cuda"))
        s.update(vm=vm, K=K, want=want, trust=trust)
        return before, after, ref

    pics = {}
    def show(name, *ims):
        sheet = Image.new("RGB", (W * len(ims), H))
        for k, im in enumerate(ims):
            sheet.paste(im, (k * W, 0))
        b = io.BytesIO()
        sheet.save(b, "JPEG", quality=88)
        pics[name] = b.getvalue()

    @torch.no_grad()
    def judge():
        """The photos kept out of training: how close the splats come (brightness fitted), all of it and on the pieces."""
        res = []
        for i in test:
            gt = imgs[i].float() / 255
            h, w = gt.shape[:2]
            out = draw(w2c[i], Ks[i], w, h)[0][0]
            rgb = out[..., :3].clamp(0, 1)
            for c in range(3):
                A = torch.stack([rgb[..., c].reshape(-1), torch.ones(h * w, device="cuda")], 1)
                rgb[..., c] = (A @ torch.linalg.lstsq(A, gt[..., c].reshape(-1, 1)).solution).view(h, w)
            err = ((rgb.clamp(0, 1) - gt) ** 2).mean(-1)
            X = spots(out[..., 3][4::8, 4::8], w2c[i], Ks[i] * torch.tensor([[1 / 8], [1 / 8], [1.0]], device="cuda"))
            on = torch.stack([in_piece(X, p) for p in room["pieces"]]).any(0).view(err[4::8, 4::8].shape)
            res.append([-10 * torch.log10(err.mean()).item(), -10 * torch.log10(err[4::8, 4::8][on].mean()).item() if on.sum() > 50 else np.nan])
        return [round(float(v), 2) for v in np.nanmean(np.array(res), 0)]

    before = judge()
    all_ = sides()
    print(len(all_), "sides,", round(time.time() - t0), "s; photos kept out:", before, flush=True)
    need = {p["id"]: [len([s for s in all_ if s["piece"] == n]), len([s for s in all_ if s["piece"] == n and s["cov"] < COVERED])] for n, p in enumerate(room["pieces"])}
    print("piece: sides, badly covered sides", need, flush=True)
    if look:
        for s in pick(all_, 0.0, []):
            if look == 2 and not s.get("alone"):
                continue
            ims = fix(s)
            show(f"{'alone' if s.get('alone') else 'look'}_{s['piece']:02d}_{int(np.degrees(s['az'])):03d}_{int(s['up'] * 100)}_{int(s['off'] * 100)}_cov{int(s['cov'] * 100):02d}.jpg", *ims)
        return {"npz": b"", "pics": pics, "report": {"seconds": round(time.time() - t0), "kept_out": before, "need": need}}

    import lpips
    like = lpips.LPIPS(net="vgg").cuda()
    for q in like.parameters():
        q.requires_grad_(False)
    total = steps * len(ROUNDS)
    lrs = {"means": 1.6e-4 * 3 * 0.15, "scales": 2.5e-3, "quats": 5e-4, "opacities": 2.5e-2, "sh0": 1.5e-3, "shN": 1.5e-3 / 20}
    opts = {k: torch.optim.Adam([{"params": params[k], "lr": lr, "name": k}], eps=1e-15) for k, lr in lrs.items()}
    strategy = MCMCStrategy(cap_max=len(params["means"]), refine_start_iter=200, refine_stop_iter=int(total * 0.8), verbose=False)
    strategy.check_sanity(params, opts)
    state = strategy.initialize_state()
    sched = torch.optim.lr_scheduler.ExponentialLR(opts["means"], gamma=0.05 ** (1 / total))
    g = torch.exp(-(torch.arange(11).float() - 5) ** 2 / (2 * 1.5 ** 2)).cuda()
    g = g / g.sum()
    win = (g[:, None] * g[None])[None, None].repeat(3, 1, 1, 1)

    def ssim(a_, b_):
        a_, b_ = a_.permute(2, 0, 1)[None], b_.permute(2, 0, 1)[None]
        f = lambda x: F.conv2d(x, win, padding=5, groups=3)
        ma, mb = f(a_), f(b_)
        va, vb, cab = f(a_ * a_) - ma * ma, f(b_ * b_) - mb * mb, f(a_ * b_) - ma * mb
        return (((2 * ma * mb + 1e-4) * (2 * cab + 9e-4)) / ((ma * ma + mb * mb + 1e-4) * (va + vb + 9e-4))).mean(1)[0]

    def seen(s):
        if not s.get("alone"):
            return draw(s["vm"], s["K"], W, H)[0][0, ..., :3]
        rgb, there, _ = draw(s["vm"], s["K"], W, H, alone(room["pieces"][s["piece"]]))
        return rgb[0, ..., :3] + (1 - there[0]) * PLAIN

    @torch.no_grad()
    def pack():
        keep = torch.sigmoid(params["opacities"]) > 0.02
        out = {k: v[keep].cpu().numpy().astype(np.float32 if k == "means" else np.float16) for k, v in params.items()}
        b = io.BytesIO()
        np.savez_compressed(b, **out, pose=a["pose"], tone=a["tone"], w2c=a["w2c"])
        return b.getvalue()

    log, taken, step = [], [], 0
    for r, worst in enumerate(ROUNDS):
        # (backs last: the repaired sides have closed in on them by then. The splats without them are kept as well)
        if r == len(ROUNDS) - 1:
            sides_only = pack()
        taken += pick([s for s in all_ if r == len(ROUNDS) - 1 or not s.get("alone")], worst, taken)
        for k, s in enumerate(taken):
            ims = fix(s)
            if k % 5 == 0:
                show(f"round{r}_{s['piece']:02d}_{k:03d}_cov{int(s['cov'] * 100):02d}.jpg", *ims)
        print("round", r, len(taken), "repaired sides", round(time.time() - t0), "s", flush=True)
        for _ in range(steps):
            i = int(rng.choice(train))
            gt = imgs[i].float() / 255
            h, w = gt.shape[:2]
            out, _, info = draw(w2c[i], Ks[i], w, h)
            strategy.step_pre_backward(params, opts, state, step, info)
            rgb = out[0, ..., :3] * torch.exp(tone[i, :3]) + tone[i, 3:]
            loss = 0.8 * (rgb - gt).abs().mean() + 0.2 * (1 - ssim(rgb, gt).mean())
            size = torch.exp(params["scales"][(info["radii"].reshape(-1, len(params["means"])) > 0).any(0)])
            top2 = size.topk(2, dim=1).values
            loss = loss + 0.02 * (top2[:, 0] / top2[:, 1].clamp(min=1e-4) - 3).clamp(0, 20).mean() + 0.5 * (size - 0.08).clamp(min=0).mean()
            s = taken[int(rng.integers(len(taken)))]
            got = seen(s)
            want, m = s["want"].float() / 255, s["trust"]
            side = 0.8 * ((got - want).abs().mean(-1) * m).mean() + 0.2 * ((1 - ssim(got, want)) * m).mean()
            # (sharpness: where the repair does not count, the splats' own picture stands in for it)
            mix = m[..., None] * want + (1 - m[..., None]) * got.detach()
            side = side + 0.1 * like(got.permute(2, 0, 1)[None] * 2 - 1, mix.permute(2, 0, 1)[None] * 2 - 1).mean()
            (loss + 0.7 * side).backward()
            for o in opts.values():
                o.step()
                o.zero_grad(set_to_none=True)
            sched.step()
            strategy.step_post_backward(params, opts, state, step, info, lr=sched.get_last_lr()[0])
            if step % 500 == 0:
                log.append([step, round(loss.item(), 4), round(side.item(), 4), len(params["means"]), round(time.time() - t0)])
                print(log[-1], flush=True)
            step += 1
    after = judge()
    with torch.no_grad():
        for k, s in enumerate(taken):
            if k % 5 == 0:
                show(f"end_{s['piece']:02d}_{k:03d}_cov{int(s['cov'] * 100):02d}.jpg", pic(seen(s)), pic(s["want"].float() / 255))
    return {"npz": pack(), "sides_only": sides_only, "pics": pics, "report": {"seconds": round(time.time() - t0), "trained_on_all": every, "kept_out_before": before, "kept_out_after": after,
            "need": need, "sides": len(taken), "log": log}}


if __name__ == "__main__" and not modal:
    import pickle
    sys.path.insert(0, "/root")
    Path("/tmp/out.pkl").write_bytes(pickle.dumps(work(int(sys.argv[1]), int(sys.argv[2]))))
