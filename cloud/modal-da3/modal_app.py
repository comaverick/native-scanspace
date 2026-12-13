"""Modal serverless GPU worker for ScanSpace Depth Anything 3 (DA3) reconstruction."""

from __future__ import annotations

import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import types
from pathlib import Path

import numpy as np
from PIL import Image

try:
    import modal
except ImportError:  # Allows importing pure-Python helpers locally without modal installed
    modal = None


DEFAULT_SUPABASE_URL = "https://mvyikzmpppigubpthipn.supabase.co"
DEFAULT_SUPABASE_KEY = "sb_publishable_RSPxWy-wgaC8XfRjxJAYPg_FxTB1WJU"
DEFAULT_MODEL_ID = "depth-anything/DA3NESTED-GIANT-LARGE-1.1"
SCR1_MAGIC = 0x53435231
# (longest image side, photos per chunk, step between chunks). The next one is used when the GPU runs out of memory.
DA3_CONFIGS = [(1008, 8, 4), (1008, 6, 3), (756, 8, 4), (504, 12, 6), (504, 8, 4), (364, 12, 6), (336, 8, 4)]
# Depth samples per photo, as a multiple of the phone's depth grid in each direction
DEPTH_GRID_SCALE = 4
# Extra shape photos (`{scanId}/raw_geo.scraw`, from new phone builds): at most this many, each in one DA3 call of
# GEO_CHUNK photos in capture order. They shape the surface; textures stay with the keyframes.
GEO_MAX_PHOTOS = 240
GEO_CHUNK = 8
# DA3 lines its poses up with ours (Umeyama), which fails for one photo or photos all taken from one spot
GEO_MIN_RUN = 4


def photo_runs(start: int, end: int, size: int) -> list[tuple[int, int]]:
    """[start, end) in runs of `size`; a short last run takes photos from the one before, so every run has at least
    GEO_MIN_RUN photos (a photo in two runs is merged like the overlapping keyframe runs)."""
    if end - start < GEO_MIN_RUN:
        return []
    runs = [(s, min(end, s + size)) for s in range(start, end, size)]
    last_s, last_e = runs[-1]
    if last_e - last_s < GEO_MIN_RUN:
        runs[-1] = (max(start, last_e - max(size, GEO_MIN_RUN)), last_e)
    return runs


def photo_sharpness(path) -> float:
    """How much fine detail a photo keeps compared with its coarse detail. Motion blur removes the fine steps first,
    so this drops for smeared photos whatever the photo shows. Higher is sharper."""
    with Image.open(path) as im:
        g = np.asarray(im.convert("L"), dtype=np.float32)

    def blocks(k):
        h, w = g.shape
        return g[: h - h % k, : w - w % k].reshape(h // k, k, w // k, k).mean(axis=(1, 3))

    def energy(b):
        return float(((b[:, 1:] - b[:, :-1]) ** 2).mean() + ((b[1:, :] - b[:-1, :]) ** 2).mean())

    return energy(blocks(2)) / max(energy(blocks(8)), 1e-6)


def parse_scr1_for_da3(raw_bytes: bytes, work_dir: str, prefix: str = "kf", keep: list | None = None) -> dict:
    """Parse an SCR1 raw_scan.scraw container into upright/rotated images + OpenCV w2c/K.

    Also reads raw_geo.scraw (shape photos: no depth grid) with prefix "geo"; `keep` picks which of its photos."""
    if len(raw_bytes) < 12:
        raise ValueError(f"SCR1 container truncated ({len(raw_bytes)} bytes)")
    magic, version, header_len = struct.unpack("<III", raw_bytes[:12])
    if magic != SCR1_MAGIC:
        raise ValueError(f"Invalid SCR1 magic: 0x{magic:08x}")
    if version != 1:
        raise ValueError(f"Unsupported SCR1 version: {version}")

    payload_base = 12 + header_len
    if payload_base > len(raw_bytes):
        raise ValueError("SCR1 header exceeds payload length")

    header = json.loads(raw_bytes[12:payload_base].decode("utf-8"))
    kfs = header.get("keyframes") or []
    if not kfs:
        raise ValueError("SCR1 contains zero keyframes")

    min_x = float(header.get("minX") or 0.0)
    floor_y = float(header.get("floorY") or 0.0)
    min_z = float(header.get("minZ") or 0.0)
    origin_shift = np.array([min_x, floor_y, min_z], dtype=np.float64)

    img_dir = Path(work_dir) / "imgs"
    rot_dir = Path(work_dir) / "imgs_rot"
    img_dir.mkdir(parents=True, exist_ok=True)
    rot_dir.mkdir(parents=True, exist_ok=True)

    f_gl2cv = np.diag([1.0, -1.0, -1.0, 1.0])
    r_cw90 = np.array([[0.0, -1.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, 1.0]], dtype=np.float64)

    img_paths: list[str] = []
    extrinsics_list: list[np.ndarray] = []
    intrinsics_list: list[np.ndarray] = []
    rotated_flags: list[bool] = []
    grid_dims: list[tuple[int, int]] = []
    names: list[str] = []
    sharpness: list[float] = []

    picked = keep if keep is not None else range(len(kfs))
    for idx in picked:
        kf = kfs[idx]
        j_off = int(kf.get("jpegOffset") or 0)
        j_len = int(kf.get("jpegLength") or 0)
        if j_len <= 0:
            raise ValueError(f"Keyframe {idx} missing embedded JPEG")

        j_start = payload_base + j_off
        j_end = j_start + j_len
        if j_end > len(raw_bytes):
            raise ValueError(f"Keyframe {idx} JPEG bounds exceed file size")

        name = f"{prefix}_{idx:03d}.jpg"
        up_path = img_dir / name
        up_path.write_bytes(raw_bytes[j_start:j_end])

        with Image.open(up_path) as im:
            w_up, h_up = im.size

        c2w_gl = np.array(kf["cameraTransform"], dtype=np.float64).reshape(4, 4).T
        c2w_gl[:3, 3] -= origin_shift
        w2c_gl = np.linalg.inv(c2w_gl)
        w2c_sens = f_gl2cv @ w2c_gl

        intr = np.array(kf["intrinsics"], dtype=np.float64).reshape(3, 3).T
        fx, fy = float(intr[0, 0]), float(intr[1, 1])
        cx, cy = float(intr[0, 2]), float(intr[1, 2])
        w_s = float(kf["imageWidth"])
        h_s = float(kf["imageHeight"])
        orient = int(kf.get("orientation") or 1)

        if orient == 6:  # .right (90 deg CW sensor -> upright)
            sx, sy = w_up / h_s, h_up / w_s
            k_up = np.array(
                [[fy * sx, 0.0, (h_s - cy) * sx], [0.0, fx * sy, cx * sy], [0.0, 0.0, 1.0]],
                dtype=np.float64,
            )
            r_cv = np.array([[0.0, -1.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, 1.0]], dtype=np.float64)
        elif orient == 8:  # .left (90 deg CCW sensor -> upright)
            sx, sy = w_up / h_s, h_up / w_s
            k_up = np.array(
                [[fy * sx, 0.0, cy * sx], [0.0, fx * sy, (w_s - cx) * sy], [0.0, 0.0, 1.0]],
                dtype=np.float64,
            )
            r_cv = np.array([[0.0, 1.0, 0.0], [-1.0, 0.0, 0.0], [0.0, 0.0, 1.0]], dtype=np.float64)
        elif orient == 3:  # .down (180 deg)
            sx, sy = w_up / w_s, h_up / h_s
            k_up = np.array(
                [[fx * sx, 0.0, (w_s - cx) * sx], [0.0, fy * sy, (h_s - cy) * sy], [0.0, 0.0, 1.0]],
                dtype=np.float64,
            )
            r_cv = np.array([[-1.0, 0.0, 0.0], [0.0, -1.0, 0.0], [0.0, 0.0, 1.0]], dtype=np.float64)
        else:  # .up (1)
            sx, sy = w_up / w_s, h_up / h_s
            k_up = np.array([[fx * sx, 0.0, cx * sx], [0.0, fy * sy, cy * sy], [0.0, 0.0, 1.0]], dtype=np.float64)
            r_cv = np.eye(3, dtype=np.float64)

        w2c_up = np.eye(4, dtype=np.float64)
        w2c_up[:3, :3] = r_cv @ w2c_sens[:3, :3]
        w2c_up[:3, 3] = r_cv @ w2c_sens[:3, 3]

        names.append(name)
        sharpness.append(photo_sharpness(up_path))
        if "gridCols" in kf:
            grid_dims.append((int(kf["gridCols"]), int(kf["gridRows"])))
        else:
            # The grid the mesh step gives a shape photo: 96 x 128 upright portrait, 128 x 96 landscape
            grid_dims.append((96, 128) if h_up >= w_up else (128, 96))

        if w_up > h_up:
            with Image.open(up_path) as im:
                arr_rot = np.rot90(np.asarray(im.convert("RGB")), k=3)
            rot_path = rot_dir / name
            Image.fromarray(arr_rot).save(rot_path, quality=96)
            fx_u, fy_u = k_up[0, 0], k_up[1, 1]
            cx_u, cy_u = k_up[0, 2], k_up[1, 2]
            k_rot = np.array([[fy_u, 0.0, h_up - cy_u], [0.0, fx_u, cx_u], [0.0, 0.0, 1.0]], dtype=np.float32)
            w2c_rot = np.eye(4, dtype=np.float32)
            w2c_rot[:3, :3] = (r_cw90 @ w2c_up[:3, :3]).astype(np.float32)
            w2c_rot[:3, 3] = (r_cw90 @ w2c_up[:3, 3]).astype(np.float32)
            img_paths.append(str(rot_path))
            extrinsics_list.append(w2c_rot)
            intrinsics_list.append(k_rot)
            rotated_flags.append(True)
        else:
            img_paths.append(str(up_path))
            extrinsics_list.append(w2c_up.astype(np.float32))
            intrinsics_list.append(k_up.astype(np.float32))
            rotated_flags.append(False)

    return {
        "img_paths": img_paths,
        "extrinsics": np.stack(extrinsics_list, axis=0),
        "intrinsics": np.stack(intrinsics_list, axis=0),
        "rotated_flags": rotated_flags,
        "grid_dims": grid_dims,
        "names": names,
        "sharpness": sharpness,
        "indices": list(picked),
    }


def parse_geometry_photos(geo_bytes: bytes, work_dir: str) -> dict | None:
    """The shape photos of raw_geo.scraw, at most GEO_MAX_PHOTOS spread evenly, plus each at grid size as RGB bytes
    (geo_rgb.u8) for the mesh step's colours. None when the file is not usable."""
    try:
        _, _, header_len = struct.unpack("<III", geo_bytes[:12])
        header = json.loads(geo_bytes[12 : 12 + header_len].decode("utf-8"))
        n = len(header.get("keyframes") or [])
        if n == 0:
            return None
        keep = list(range(n)) if n <= GEO_MAX_PHOTOS else [i * n // GEO_MAX_PHOTOS for i in range(GEO_MAX_PHOTOS)]
        geo = parse_scr1_for_da3(geo_bytes, work_dir, prefix="geo", keep=keep)
    except Exception as exc:  # A bad extra file never fails the scan
        print(f"[geo] skipped: {exc}", flush=True)
        return None
    rgb_path = os.path.join(work_dir, "geo_rgb.u8")
    offsets = []
    cursor = 0
    with open(rgb_path, "wb") as f:
        for name, (cols, rows) in zip(geo["names"], geo["grid_dims"]):
            with Image.open(Path(work_dir) / "imgs" / name) as im:
                data = np.asarray(im.convert("RGB").resize((cols, rows), Image.BILINEAR), dtype=np.uint8).tobytes()
            f.write(data)
            offsets.append(cursor)
            cursor += len(data)
    geo["rgb_path"] = rgb_path
    geo["rgb_offsets"] = offsets
    return geo


def combine_photos(parsed: dict, geo: dict | None) -> dict:
    """Keyframes then shape photos, as one list for DA3, and the DA3 calls: keyframes as before (overlapping runs),
    shape photos in runs of GEO_CHUNK in capture order."""
    n_kf = len(parsed["names"])
    out = dict(parsed)
    out["n_kf"] = n_kf
    out["geo_spans"] = []
    if not geo:
        return out
    for key in ("img_paths", "rotated_flags", "grid_dims", "names", "sharpness"):
        out[key] = list(parsed[key]) + list(geo[key])
    out["extrinsics"] = np.concatenate([parsed["extrinsics"], geo["extrinsics"]], axis=0)
    out["intrinsics"] = np.concatenate([parsed["intrinsics"], geo["intrinsics"]], axis=0)
    n_all = len(out["names"])
    out["geo_spans"] = [(n_kf, n_all)]
    return out


class ProgressReporter:
    """Writes {scanId}/progress.json, which the phone reads to show a real progress bar. The uploads run on one
    background thread and only the latest report is sent, so they never slow the scan, and a failed upload is ignored."""

    def __init__(self, supabase_url: str, headers: dict, scan_id: str, progress_id: str):
        import threading

        self.url = f"{supabase_url}/storage/v1/object/scan-captures/{scan_id}/progress.json"
        self.headers = {**headers, "Content-Type": "application/json", "x-upsert": "true", "cache-control": "no-cache"}
        self.progress_id = progress_id
        self.t0 = time.time()
        self.lock = threading.Lock()
        self.wake = threading.Event()
        self.pending = None
        self.closed = False
        self.thread = threading.Thread(target=self._run, daemon=True)
        self.thread.start()

    def report(self, stage: str, done: int = 0, total: int = 0, attempt: int = 0) -> None:
        body = {"progressId": self.progress_id, "stage": stage, "done": int(done), "total": int(total),
                "attempt": int(attempt), "elapsedMs": int((time.time() - self.t0) * 1000)}
        with self.lock:
            self.pending = body
        self.wake.set()

    def close(self) -> None:
        self.closed = True
        self.wake.set()
        self.thread.join(timeout=5)

    def _run(self) -> None:
        import requests

        while True:
            self.wake.wait()
            self.wake.clear()
            with self.lock:
                body, self.pending = self.pending, None
            if body is not None:
                try:
                    requests.post(self.url, headers=self.headers, data=json.dumps(body).encode("utf-8"), timeout=10)
                except Exception:  # noqa: BLE001 - progress is best effort
                    pass
            if self.closed:
                return


# The filled room surfaces are made by a CPU-only job after the mesh, so the GPU stops billing and the app gets the
# room first (about +$0.005 a scan). Set False to skip them.
FILLED_SURFACES = False  # paused: the filled walls looked unlike the scan
PIECE_OUTLINES = True  # photo outlines that let the app cut merged pieces apart (separate GPU job, never blocks the scan)


def write_keyframe_photos(raw_bytes: bytes, work_dir: str) -> None:
    """Only the keyframe JPEGs of an SCR1 capture, as imgs/kf_000.jpg ... (what the mesh's textures refer to)."""
    _, _, header_len = struct.unpack("<III", raw_bytes[:12])
    base = 12 + header_len
    header = json.loads(raw_bytes[12:base].decode("utf-8"))
    img_dir = Path(work_dir) / "imgs"
    img_dir.mkdir(parents=True, exist_ok=True)
    for idx, kf in enumerate(header.get("keyframes") or []):
        off, n = int(kf.get("jpegOffset") or 0), int(kf.get("jpegLength") or 0)
        if n > 0:
            (img_dir / f"kf_{idx:03d}.jpg").write_bytes(raw_bytes[base + off:base + off + n])


def scan_room_outline(raw_bytes: bytes):
    """The capture's floor outline (mesh coordinates) and ceiling height."""
    _, _, header_len = struct.unpack("<III", raw_bytes[:12])
    header = json.loads(raw_bytes[12:12 + header_len].decode("utf-8"))
    min_x, min_z = float(header.get("minX") or 0.0), float(header.get("minZ") or 0.0)
    polygon = [[float(p[0]) - min_x, float(p[1]) - min_z] for p in header.get("polygon") or []]
    return polygon, float(header.get("ceilingHeight") or 2.5)


def find_pieces(work_dir, mesh_path, manifest_path, polygon, ceiling):
    """The app's own shape split (scanObjects.js), run with node: the pieces to outline or fill behind."""
    pieces_path = os.path.join(work_dir, "pieces.json")
    proc = subprocess.run(
        ["node", "/opt/scanspace/scan_pieces_cli.mjs", "--mesh", mesh_path, "--manifest", manifest_path,
         "--polygon", json.dumps(polygon), "--ceiling", str(ceiling), "--core-dir", "/opt/scanspace/core",
         "--out", pieces_path],
        capture_output=True, text=True, timeout=120,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"pieces: {proc.stderr[-300:]}")
    with open(pieces_path, "r", encoding="utf-8") as f:
        return json.load(f)


def make_filled_surfaces(scan_id, raw_bytes, work_dir, mesh_path, manifest_path, manifest, supabase_url, headers):
    import requests

    if "/opt/scanspace" not in sys.path:
        here = "/opt/scanspace" if os.path.isdir("/opt/scanspace") else os.path.dirname(os.path.abspath(__file__))
        sys.path.insert(0, here)
    import holefill

    _, _, header_len = struct.unpack("<III", raw_bytes[:12])
    header = json.loads(raw_bytes[12:12 + header_len].decode("utf-8"))
    min_x, min_z = float(header.get("minX") or 0.0), float(header.get("minZ") or 0.0)
    polygon = [[float(p[0]) - min_x, float(p[1]) - min_z] for p in header.get("polygon") or []]
    ceiling = float(header.get("ceilingHeight") or 2.5)
    if len(polygon) < 3:
        raise ValueError("no room outline in the capture")
    pieces_path = os.path.join(work_dir, "pieces.json")
    proc = subprocess.run(
        ["node", "/opt/scanspace/scan_pieces_cli.mjs", "--mesh", mesh_path, "--manifest", manifest_path,
         "--polygon", json.dumps(polygon), "--ceiling", str(ceiling), "--core-dir", "/opt/scanspace/core",
         "--out", pieces_path],
        capture_output=True, text=True, timeout=120,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"pieces: {proc.stderr[-300:]}")
    with open(mesh_path, "rb") as f:
        mesh_bytes = f.read()
    with open(pieces_path, "r", encoding="utf-8") as f:
        pieces = json.load(f)
    img_dir = Path(work_dir) / "imgs"
    files, planes = holefill.build(mesh_bytes, manifest, lambda k: str(img_dir / f"kf_{k:03d}.jpg"), pieces, polygon, ceiling)
    folder = f"{scan_id}/holefill"
    for name, data in list(files.items()) + [("planes.json", json.dumps(planes).encode("utf-8"))]:
        up = requests.post(
            f"{supabase_url}/storage/v1/object/scan-captures/{folder}/{name}",
            headers={**headers, "Content-Type": "application/json" if name.endswith(".json") else "image/jpeg", "x-upsert": "true"},
            data=data,
            timeout=60,
        )
        if not up.ok:
            raise RuntimeError(f"upload {name} ({up.status_code})")
    return {"folder": folder, "planes": planes}


if modal is not None:
    _RESOLVED = Path(__file__).resolve()
    REPO_ROOT = _RESOLVED.parents[2] if len(_RESOLVED.parents) > 2 else _RESOLVED.parent

    app = modal.App("scanspace-da3")
    hf_volume = modal.Volume.from_name("scanspace-da3-hf-cache", create_if_missing=True)

    image = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("git", "curl", "ca-certificates")
        .run_commands(
            "curl -fsSL https://deb.nodesource.com/setup_20.x | bash - && apt-get install -y nodejs && rm -rf /var/lib/apt/lists/*",
            "git clone --depth 1 https://github.com/ByteDance-Seed/Depth-Anything-3.git /opt/Depth-Anything-3",
        )
        .pip_install(
            "fastapi[standard]",
            "torch",
            "torchvision",
            "numpy",
            "pillow",
            "addict",
            "omegaconf",
            "einops",
            "safetensors",
            "huggingface_hub",
            "timm",
            "e3nn",
            "pillow-heif",
            "evo",
            "requests",
        )
        .pip_install("opencv-python-headless", "imageio", "trimesh", "plyfile")
        .run_commands(
            "python -c \"import sys, types; sys.path.insert(0, '/opt/Depth-Anything-3/src'); "
            "import depth_anything_3.utils as u; f = types.ModuleType('depth_anything_3.utils.export'); "
            "f.export = lambda *a, **k: None; sys.modules['depth_anything_3.utils.export'] = f; "
            "setattr(u, 'export', f); from depth_anything_3.api import DepthAnything3; print('DA3_IMPORT_OK')\""
        )
        .env({"HF_HOME": "/models/hf-cache", "TORCH_HOME": "/models/hf-cache"})
        # Build steps before any local file (Modal adds local files at container start)
        .run_commands("mkdir -p /opt/scanspace/core && echo '{\"type\":\"module\"}' > /opt/scanspace/core/package.json")
        .add_local_file(
            str(REPO_ROOT / "scripts" / "pull-scan.mjs"),
            "/opt/scanspace/scripts/pull-scan.mjs",
        )
        .add_local_file(
            str(REPO_ROOT / "scripts" / "reconstruct-scan.mjs"),
            "/opt/scanspace/scripts/reconstruct-scan.mjs",
        )
        .add_local_file(
            str(REPO_ROOT / "cloud" / "modal-da3" / "reconstruct_da3_cli.mjs"),
            "/opt/scanspace/reconstruct_da3_cli.mjs",
        )
        # Filled room surfaces: the app's own piece finder, then the fill
        .add_local_file(str(REPO_ROOT / "src" / "features" / "scanspace" / "core" / "scanObjects.js"), "/opt/scanspace/core/scanObjects.js")
        .add_local_file(str(REPO_ROOT / "src" / "features" / "scanspace" / "core" / "scanMeshBinary.js"), "/opt/scanspace/core/scanMeshBinary.js")
        .add_local_file(str(REPO_ROOT / "cloud" / "modal-da3" / "scan_pieces_cli.mjs"), "/opt/scanspace/scan_pieces_cli.mjs")
        .add_local_file(str(REPO_ROOT / "cloud" / "modal-da3" / "holefill.py"), "/opt/scanspace/holefill.py")
    )

    def _warm_sam():
        from sam2.build_sam import build_sam2_hf
        build_sam2_hf("facebook/sam2.1-hiera-large", device="cpu")

    # Piece outlines: its own small image (SAM 2 + node for the app's piece finder), so the depth worker's image is untouched
    outlines_image = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("git", "curl", "ca-certificates", "libgl1", "libglib2.0-0")
        .run_commands("curl -fsSL https://deb.nodesource.com/setup_20.x | bash - && apt-get install -y nodejs && rm -rf /var/lib/apt/lists/*")
        .pip_install("torch==2.5.1", "torchvision==0.20.1", index_url="https://download.pytorch.org/whl/cu124")
        .env({"SAM2_BUILD_CUDA": "0"})
        .pip_install("git+https://github.com/facebookresearch/sam2.git", "huggingface_hub", "pillow", "numpy", "requests")
        .run_function(_warm_sam)
        .run_commands("mkdir -p /opt/scanspace/core && echo '{\"type\":\"module\"}' > /opt/scanspace/core/package.json")
        .add_local_file(str(REPO_ROOT / "src" / "features" / "scanspace" / "core" / "scanObjects.js"), "/opt/scanspace/core/scanObjects.js")
        .add_local_file(str(REPO_ROOT / "src" / "features" / "scanspace" / "core" / "scanMeshBinary.js"), "/opt/scanspace/core/scanMeshBinary.js")
        .add_local_file(str(REPO_ROOT / "cloud" / "modal-da3" / "scan_pieces_cli.mjs"), "/opt/scanspace/scan_pieces_cli.mjs")
        .add_local_file(str(REPO_ROOT / "cloud" / "modal-da3" / "holefill.py"), "/opt/scanspace/holefill.py")
        .add_local_file(str(REPO_ROOT / "cloud" / "modal-da3" / "piece_outlines.py"), "/opt/scanspace/piece_outlines.py")
    )

    @app.cls(
        image=image,
        gpu="L4",
        volumes={"/models/hf-cache": hf_volume},
        # 900 s: with 240 shape photos DA3 alone takes about 6 minutes
        timeout=900,
        scaledown_window=30,
        max_containers=1,
    )
    class DA3Worker:
        @modal.enter()
        def load_model(self):
            import torch

            src_path = "/opt/Depth-Anything-3/src"
            if src_path not in sys.path:
                sys.path.insert(0, src_path)

            import depth_anything_3.utils as _da3_utils

            fake_export = types.ModuleType("depth_anything_3.utils.export")
            fake_export.export = lambda *a, **k: None
            sys.modules["depth_anything_3.utils.export"] = fake_export
            setattr(_da3_utils, "export", fake_export)

            from depth_anything_3.api import DepthAnything3

            self.torch = torch
            self.model_id = DEFAULT_MODEL_ID
            self.model = DepthAnything3.from_pretrained(self.model_id).to("cuda").eval()
            hf_volume.commit()

        def _infer_chunked_depths(self, parsed: dict, grid_scale: int = DEPTH_GRID_SCALE, on_chunk=None) -> tuple[np.ndarray, list[int], list[list[int]], str]:
            torch = self.torch
            img_paths = parsed["img_paths"]
            extrinsics = parsed["extrinsics"]
            intrinsics = parsed["intrinsics"]
            rotated_flags = parsed["rotated_flags"]
            grid_dims = parsed["grid_dims"]
            n_frames = len(img_paths)
            # Without shape photos: every photo is a keyframe and there are no extra calls
            n_kf = parsed.get("n_kf", n_frames)
            geo_spans = parsed.get("geo_spans", [])

            for attempt, (res, chunk_sz, step) in enumerate(DA3_CONFIGS):
                try:
                    starts = list(range(0, max(1, n_kf - chunk_sz + 1), step))
                    if starts[-1] + chunk_sz < n_kf:
                        starts.append(max(0, n_kf - chunk_sz))
                    spans = [(s, min(n_kf, s + chunk_sz)) for s in starts]
                    # Smaller runs when the GPU ran out of memory on bigger ones
                    for gs, ge in geo_spans:
                        spans += photo_runs(gs, ge, min(chunk_sz, GEO_CHUNK))

                    depth_sum = [None] * n_frames
                    w_sum = [None] * n_frames
                    if on_chunk:
                        on_chunk(0, len(spans), attempt)

                    skipped = 0
                    for chunk_no, (s, e) in enumerate(spans, start=1):
                        try:
                            with torch.inference_mode(), torch.amp.autocast("cuda", dtype=torch.bfloat16):
                                pred = self.model.inference(
                                    image=img_paths[s:e],
                                    extrinsics=extrinsics[s:e],
                                    intrinsics=intrinsics[s:e],
                                    process_res=res,
                                    process_res_method="upper_bound_resize",
                                    export_dir=None,
                                )
                        except torch.OutOfMemoryError:
                            raise
                        except Exception as exc:
                            # One bad run (e.g. all photos from one spot) must not fail the scan: its photos keep
                            # whatever other runs gave them, or no DA3 depth (the mesh step then skips them)
                            skipped += 1
                            print(f"[da3] run {s}-{e} skipped: {type(exc).__name__}: {exc}", flush=True)
                            torch.cuda.empty_cache()
                            if on_chunk:
                                on_chunk(chunk_no, len(spans), attempt)
                            continue
                        d_chunk = pred.depth
                        c_chunk = pred.conf if getattr(pred, "conf", None) is not None else np.ones_like(d_chunk)
                        for k_local, idx in enumerate(range(s, e)):
                            d = d_chunk[k_local].astype(np.float32)
                            c = np.clip(c_chunk[k_local].astype(np.float32), 1e-3, 1e4)
                            if rotated_flags[idx]:
                                d = np.rot90(d, k=1)
                                c = np.rot90(c, k=1)
                            tw, th = (n * grid_scale for n in grid_dims[idx])
                            # NEAREST: a mean across an object's edge floats in the air between object and wall
                            d_rs = np.array(
                                Image.fromarray(d, mode="F").resize((tw, th), Image.NEAREST),
                                dtype=np.float32,
                                copy=True,
                            )
                            c_rs = np.array(
                                Image.fromarray(c, mode="F").resize((tw, th), Image.NEAREST),
                                dtype=np.float32,
                                copy=True,
                            )
                            if depth_sum[idx] is None:
                                depth_sum[idx] = (d_rs * c_rs).copy()
                                w_sum[idx] = c_rs.copy()
                            else:
                                depth_sum[idx] += d_rs * c_rs
                                w_sum[idx] += c_rs
                        del pred
                        torch.cuda.empty_cache()
                        if on_chunk:
                            on_chunk(chunk_no, len(spans), attempt)

                    flat_parts = []
                    offsets = []
                    dims_out = []
                    cursor = 0
                    if skipped:
                        print(f"[da3] {skipped} of {len(spans)} runs skipped", flush=True)
                    if all(depth_sum[i] is None for i in range(n_kf)):
                        raise RuntimeError("Depth Anything 3 gave no depth for any keyframe")
                    for i in range(n_frames):
                        if depth_sum[i] is None:
                            w, h = (n * grid_scale for n in grid_dims[i])
                            depth_sum[i] = np.zeros((h, w), dtype=np.float32)
                            w_sum[i] = np.ones((h, w), dtype=np.float32)
                        merged = (depth_sum[i] / np.maximum(w_sum[i], 1e-6)).astype(np.float32).reshape(-1)
                        offsets.append(cursor)
                        dims_out.append([n * grid_scale for n in grid_dims[i]])
                        flat_parts.append(merged)
                        cursor += merged.size
                    return np.concatenate(flat_parts), offsets, dims_out, f"{self.model_id}@res{res}_chunk{chunk_sz}"
                except torch.OutOfMemoryError:
                    torch.cuda.empty_cache()

            raise RuntimeError("Depth Anything 3 ran out of GPU VRAM on all chunk sizes")

        @modal.fastapi_endpoint(method="POST")
        def enhance_scan(self, body: dict):
            import requests

            t0 = time.time()
            scan_id = str(body.get("scanId") or "").strip()
            bundle_path = str(body.get("bundlePath") or (f"{scan_id}/raw_scan.scraw" if scan_id else "")).strip()
            supabase_url = str(body.get("supabaseUrl") or DEFAULT_SUPABASE_URL).rstrip("/")
            supabase_key = str(body.get("supabaseKey") or DEFAULT_SUPABASE_KEY).strip()

            if not scan_id or not bundle_path:
                return {"ok": False, "error": "scanId and bundlePath are required"}

            headers = {
                "apikey": supabase_key,
                "Authorization": f"Bearer {supabase_key}",
            }

            work_dir = tempfile.mkdtemp(prefix=f"da3_{scan_id[:8]}_")
            progress = ProgressReporter(supabase_url, headers, scan_id, str(body.get("progressId") or ""))
            try:
                progress.report("download")
                dl_url = f"{supabase_url}/storage/v1/object/scan-captures/{bundle_path}"
                dl_resp = requests.get(dl_url, headers=headers, timeout=90)
                if dl_resp.status_code != 200:
                    return {
                        "ok": False,
                        "error": f"Failed to download {bundle_path} ({dl_resp.status_code})",
                    }
                raw_bytes = dl_resp.content
                raw_path = os.path.join(work_dir, "raw_scan.scraw")
                with open(raw_path, "wb") as f:
                    f.write(raw_bytes)

                progress.report("prepare")
                parsed = parse_scr1_for_da3(raw_bytes, work_dir)
                # Shape photos from new phone builds, beside the raw scan. Optional: older scans have none.
                geo = None
                geo_path = None
                if body.get("geometryPhotos", True) is not False:
                    geo_resp = requests.get(
                        f"{supabase_url}/storage/v1/object/scan-captures/{scan_id}/raw_geo.scraw", headers=headers, timeout=90
                    )
                    if geo_resp.status_code == 200 and len(geo_resp.content) > 12:
                        geo_path = os.path.join(work_dir, "raw_geo.scraw")
                        with open(geo_path, "wb") as f:
                            f.write(geo_resp.content)
                        geo = parse_geometry_photos(geo_resp.content, work_dir)
                parsed = combine_photos(parsed, geo)
                t_da3 = time.time()
                # Opt-in for tests: depthScale 4 keeps DA3 depth at 4x the phone grid (384x512) instead of 2x
                grid_scale = 4 if body.get("depthScale") == 4 else DEPTH_GRID_SCALE
                depths_flat, offsets, dims_out, used_model = self._infer_chunked_depths(
                    parsed, grid_scale, on_chunk=lambda done, total, attempt: progress.report("depth", done, total, attempt)
                )
                da3_ms = int((time.time() - t_da3) * 1000)

                depths_bin_path = os.path.join(work_dir, "depths.f32")
                meta_path = os.path.join(work_dir, "depths_meta.json")
                depths_flat.astype("<f4", copy=False).tofile(depths_bin_path)
                with open(meta_path, "w", encoding="utf-8") as f:
                    json.dump(
                        {
                            "count": len(parsed["names"]),
                            "names": parsed["names"],
                            "sharpness": parsed["sharpness"],
                            "geoCount": len(geo["names"]) if geo else 0,
                            "geoIndices": geo["indices"] if geo else [],
                            "geoRgbOffsets": geo["rgb_offsets"] if geo else [],
                            "offsets": offsets,
                            "dims": dims_out,
                            "model": used_model,
                        },
                        f,
                    )

                out_mesh_path = os.path.join(work_dir, "mesh_da3.bin")
                out_manifest_path = os.path.join(work_dir, "manifest_da3.json")
                progress.report("mesh")
                proc = subprocess.run(
                    [
                        "node",
                        "/opt/scanspace/reconstruct_da3_cli.mjs",
                        "--raw",
                        raw_path,
                        "--depths-bin",
                        depths_bin_path,
                        "--meta",
                        meta_path,
                        "--out-mesh",
                        out_mesh_path,
                        "--out-manifest",
                        out_manifest_path,
                        "--scripts-dir",
                        "/opt/scanspace/scripts",
                    ]
                    + (["--geo-raw", geo_path, "--geo-rgb", geo["rgb_path"]] if geo else []),
                    capture_output=True,
                    text=True,
                    timeout=480,
                    # Opt-in for tests: fineFactor 4 runs the furniture pass at 1.25 cm
                    env={**os.environ, "SCANSPACE_FINE_FACTOR": "4" if body.get("fineFactor") == 4 else "2"},
                )
                if proc.returncode != 0:
                    return {
                        "ok": False,
                        "error": f"TSDF reconstruction failed: {proc.stderr[-600:] or proc.stdout[-600:]}",
                    }

                with open(out_mesh_path, "rb") as f:
                    mesh_bytes = f.read()
                with open(out_manifest_path, "r", encoding="utf-8") as f:
                    manifest = json.load(f)

                mesh_obj_path = f"{scan_id}/mesh_da3.bin"
                manifest_obj_path = f"{scan_id}/manifest_da3.json"
                progress.report("save")

                up_mesh = requests.post(
                    f"{supabase_url}/storage/v1/object/scan-captures/{mesh_obj_path}",
                    headers={**headers, "Content-Type": "application/octet-stream", "x-upsert": "true"},
                    data=mesh_bytes,
                    timeout=90,
                )
                if not up_mesh.ok:
                    return {"ok": False, "error": f"Failed to upload {mesh_obj_path} ({up_mesh.status_code})"}

                # Opt-in, for testing changes to the mesh step without the GPU: DA3 depth as gzip float16 (~10-15 MB)
                if body.get("saveDepths") is True:
                    import gzip

                    depth_obj_path = f"{scan_id}/da3_depths.f16.gz"
                    requests.post(
                        f"{supabase_url}/storage/v1/object/scan-captures/{depth_obj_path}",
                        headers={**headers, "Content-Type": "application/gzip", "x-upsert": "true"},
                        data=gzip.compress(depths_flat.astype("<f2").tobytes(), compresslevel=6),
                        timeout=90,
                    )
                    with open(meta_path, "rb") as f:
                        requests.post(
                            f"{supabase_url}/storage/v1/object/scan-captures/{scan_id}/da3_depths_meta.json",
                            headers={**headers, "Content-Type": "application/json", "x-upsert": "true"},
                            data=f.read(),
                            timeout=30,
                        )

                # Filled walls, floor and ceiling for behind the scan, from a separate CPU job. Never fails the scan: without
                # them the app keeps its plain backing. body.filledSurfaces = False skips them for one call.
                if FILLED_SURFACES and body.get("filledSurfaces", True) is not False:
                    try:
                        fill_surfaces_job.spawn(scan_id, bundle_path, supabase_url, supabase_key, json.loads(json.dumps(manifest)))
                        # The app looks for {folder}/planes.json until it appears (it is uploaded last)
                        manifest["filledSurfaces"] = {"folder": f"{scan_id}/holefill", "pending": True}
                    except Exception as exc:  # noqa: BLE001 - reported, the mesh is still good
                        manifest["filledSurfacesError"] = str(exc)[-400:]

                # Photo outlines for cutting merged pieces apart, from a separate GPU job a minute or two later. Never fails the
                # scan: without them the app cuts by shape alone. body.pieceOutlines = False skips them for one call.
                if PIECE_OUTLINES and body.get("pieceOutlines", True) is not False:
                    try:
                        piece_outlines_job.spawn(scan_id, bundle_path, supabase_url, supabase_key, json.loads(json.dumps(manifest)))
                        # The app looks for this file until it appears
                        manifest["photoLabels"] = {"path": f"{scan_id}/photo_labels.json", "pending": True}
                    except Exception as exc:  # noqa: BLE001 - reported, the mesh is still good
                        manifest["photoLabelsError"] = str(exc)[-400:]

                up_manifest = requests.post(
                    f"{supabase_url}/storage/v1/object/scan-captures/{manifest_obj_path}",
                    headers={**headers, "Content-Type": "application/json", "x-upsert": "true"},
                    data=json.dumps(manifest).encode("utf-8"),
                    timeout=30,
                )
                if not up_manifest.ok:
                    return {"ok": False, "error": f"Failed to upload {manifest_obj_path} ({up_manifest.status_code})"}

                return {
                    "ok": True,
                    "scanId": scan_id,
                    "meshPath": mesh_obj_path,
                    "manifestPath": manifest_obj_path,
                    "meshBytes": len(mesh_bytes),
                    "da3Ms": da3_ms,
                    "totalMs": int((time.time() - t0) * 1000),
                    "manifest": manifest,
                    "stats": manifest.get("stats", {}),
                }
            finally:
                progress.close()
                shutil.rmtree(work_dir, ignore_errors=True)

    # numpy work is mostly one core: 2 cores and ~2-3 min is about $0.005 a scan
    @app.function(image=image, cpu=2.0, memory=4096, timeout=600)
    def fill_surfaces_job(scan_id: str, bundle_path: str, supabase_url: str, supabase_key: str, manifest: dict):
        """CPU only: filled walls, floor and ceiling for a scan whose mesh_da3.bin is already uploaded."""
        import requests

        headers = {"apikey": supabase_key, "Authorization": f"Bearer {supabase_key}"}
        base = f"{supabase_url.rstrip('/')}/storage/v1/object/scan-captures"
        work_dir = tempfile.mkdtemp(prefix=f"fill_{scan_id[:8]}_")
        t0 = time.time()
        try:
            got = {}
            # The manifest comes with the call: its upload may not have happened yet
            for key, path in (("raw", bundle_path), ("mesh", f"{scan_id}/mesh_da3.bin")):
                r = requests.get(f"{base}/{path}", headers=headers, timeout=90)
                if r.status_code != 200:
                    raise RuntimeError(f"download {path} ({r.status_code})")
                got[key] = r.content
            mesh_path = os.path.join(work_dir, "mesh_da3.bin")
            manifest_path = os.path.join(work_dir, "manifest_da3.json")
            with open(mesh_path, "wb") as f:
                f.write(got["mesh"])
            with open(manifest_path, "w", encoding="utf-8") as f:
                json.dump(manifest, f)
            write_keyframe_photos(got["raw"], work_dir)
            result = make_filled_surfaces(scan_id, got["raw"], work_dir, mesh_path, manifest_path,
                                          manifest, supabase_url.rstrip("/"), headers)
            return {"ok": True, "planes": len(result["planes"]), "ms": int((time.time() - t0) * 1000)}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": str(exc)[-400:]}
        finally:
            shutil.rmtree(work_dir, ignore_errors=True)

    # About 1-2 minutes of L4 a scan (most of it SAM 2's automatic outlines): roughly $0.02
    @app.function(image=outlines_image, gpu="L4", cpu=2.0, memory=8192, timeout=600)
    def piece_outlines_job(scan_id: str, bundle_path: str, supabase_url: str, supabase_key: str, manifest: dict):
        """Uploads {scanId}/photo_labels.json: which pieces the photos show as separate things (piece_outlines.py)."""
        import requests

        sys.path.insert(0, "/opt/scanspace")
        import piece_outlines

        headers = {"apikey": supabase_key, "Authorization": f"Bearer {supabase_key}"}
        base = f"{supabase_url.rstrip('/')}/storage/v1/object/scan-captures"
        work_dir = tempfile.mkdtemp(prefix=f"outl_{scan_id[:8]}_")
        t0 = time.time()
        try:
            got = {}
            for key, path in (("raw", bundle_path), ("mesh", f"{scan_id}/mesh_da3.bin")):
                r = requests.get(f"{base}/{path}", headers=headers, timeout=90)
                if r.status_code != 200:
                    raise RuntimeError(f"download {path} ({r.status_code})")
                got[key] = r.content
            mesh_path = os.path.join(work_dir, "mesh_da3.bin")
            manifest_path = os.path.join(work_dir, "manifest_da3.json")
            with open(mesh_path, "wb") as f:
                f.write(got["mesh"])
            with open(manifest_path, "w", encoding="utf-8") as f:
                json.dump(manifest, f)
            write_keyframe_photos(got["raw"], work_dir)
            polygon, ceiling = scan_room_outline(got["raw"])
            if len(polygon) < 3:
                raise ValueError("no room outline in the capture")
            pieces = find_pieces(work_dir, mesh_path, manifest_path, polygon, ceiling)
            img_dir = Path(work_dir) / "imgs"
            labels, stats = piece_outlines.build(got["mesh"], manifest, lambda k: str(img_dir / f"kf_{k:03d}.jpg"),
                                                 pieces, polygon, ceiling)
            labels["stats"] = {**stats, "ms": int((time.time() - t0) * 1000)}
            up = requests.post(f"{base}/{scan_id}/photo_labels.json",
                               headers={**headers, "Content-Type": "application/json", "x-upsert": "true"},
                               data=json.dumps(labels, separators=(",", ":")).encode("utf-8"), timeout=60)
            if not up.ok:
                raise RuntimeError(f"upload photo_labels.json ({up.status_code})")
            return {"ok": True, **labels["stats"]}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": str(exc)[-400:]}
        finally:
            shutil.rmtree(work_dir, ignore_errors=True)
