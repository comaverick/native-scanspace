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


def fetch_geo_bundle(supabase_url: str, headers: dict, scan_id: str):
    """The scan's shape photos as one raw_geo.scraw. New phone builds send each photo while the scan runs
    ({scanId}/geo_parts/<file>) and at Finish only raw_geo_index.json (the bundle's header, naming each photo's file):
    the bundle is put together here, and saved beside the scan for the later jobs. None without shape photos."""
    import concurrent.futures
    import struct
    import threading

    import requests

    base = f"{supabase_url}/storage/v1/object/scan-captures/{scan_id}"
    r = requests.get(f"{base}/raw_geo.scraw", headers=headers, timeout=90)
    if r.status_code == 200 and len(r.content) > 12:
        return r.content
    r = requests.get(f"{base}/raw_geo_index.json", headers=headers, timeout=30)
    if r.status_code != 200:
        return None
    try:
        header = r.json()
        files = [k["file"] for k in header["keyframes"]]
    except Exception:  # noqa: BLE001
        return None

    def part(name):
        for _ in range(3):
            pr = requests.get(f"{base}/geo_parts/{name}", headers=headers, timeout=60)
            if pr.status_code == 200:
                return pr.content
        raise RuntimeError(f"geo part {name} ({pr.status_code})")

    with concurrent.futures.ThreadPoolExecutor(16) as ex:
        parts = list(ex.map(part, files))
    # offsets as the photos really are (the header's were counted on the phone from the same files)
    off = 0
    for k, b in zip(header["keyframes"], parts):
        k["jpegOffset"], k["jpegLength"] = off, len(b)
        off += len(b)
    hj = json.dumps(header).encode("utf-8")
    bundle = struct.pack("<3I", 0x53435231, 1, len(hj)) + hj + b"".join(parts)

    def save():
        try:
            requests.post(f"{base}/raw_geo.scraw", headers={**headers, "Content-Type": "application/octet-stream", "x-upsert": "true"},
                          data=bundle, timeout=120)
        except Exception:  # noqa: BLE001
            pass

    threading.Thread(target=save, daemon=True).start()
    return bundle


def da3_spans(n_kf: int, geo_spans: list, chunk_sz: int, step: int) -> list[tuple[int, int]]:
    """The DA3 calls of a scan: keyframes in overlapping runs, shape photos in runs of GEO_CHUNK."""
    starts = list(range(0, max(1, n_kf - chunk_sz + 1), step))
    if starts[-1] + chunk_sz < n_kf:
        starts.append(max(0, n_kf - chunk_sz))
    spans = [(s, min(n_kf, s + chunk_sz)) for s in starts]
    for gs, ge in geo_spans:
        spans += photo_runs(gs, ge, min(chunk_sz, GEO_CHUNK))
    return spans


def split_even(items: list, n: int) -> list[list]:
    """items in n contiguous groups of about equal size (neighbouring runs share photos: keep them together)."""
    n = max(1, min(n, len(items)))
    out, at = [], 0
    for k in range(n):
        size = len(items) // n + (1 if k < len(items) % n else 0)
        out.append(items[at:at + size])
        at += size
    return out


def to_grid(arr: np.ndarray, rotated: bool, tw: int, th: int) -> np.ndarray:
    """One DA3 output map turned back upright and resized to the photo's depth grid (NEAREST: a mean across an
    object's edge would float in the air between object and wall)."""
    a = arr.astype(np.float32)
    if rotated:
        a = np.rot90(a, k=1)
    return np.array(Image.fromarray(np.ascontiguousarray(a), mode="F").resize((tw, th), Image.NEAREST), dtype=np.float32, copy=True)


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
# The depth step's DA3 runs go to this many GPU containers at once (each loads the model once, then takes its share of
# runs in order); the main container only coordinates and builds the mesh on CPU. 1 keeps them all on one GPU.
DA3_RUNNERS = 6
# Second stage: seam leveling, simplified pieces, hole patches ({scanId}/stage2/), after the room is shown. It runs
# after the photo outlines (so its pieces are cut exactly like the app's), or straight away without them.
STAGE2 = True
STAGE2_CORES = 8         # each wall, the floor and the ceiling on its own, beside the simplified pieces
OUTLINE_GPUS = 3         # GPUs the outlined photos are shared over
OUTLINES_WARM_SEC = 50   # into the mesh step (about 95 s): the outlines' GPU starts loading its model
PIECE_OUTLINES = True  # photo outlines that let the app cut merged pieces apart (separate GPU job, never blocks the scan)
# On for live scans since 2026-12-18 (a request can turn each off: body depthFix / recognize = false):
# DEPTH_FIX: one scale per photo so overlapping photos agree (harmonize_depths.py), then no per-photo warp in the mesh
# step, and the shape photos colour the mesh as much as the key photos (fewer doubled, confetti-like surfaces)
DEPTH_FIX = True
# RECOGNIZE: the second stage finds the furniture again in wide pictures drawn from the scan (cloud/recognize: Grounding
# DINO boxes on CPU, SAM 2 outlines on the outline_photos GPUs, view consensus); the solid models are checked against
# the scan, and stage2/regroup.json gives the app the piece list (pieces stand as solid models). Some 2-3 min more
RECOGNIZE = True
RECOGNIZE_BOX_CONTAINERS = 8   # the wide views (~40) shared over this many box finders, 5 each
RECOGNIZE_OUTLINE_GPUS = 4     # and over this many outline GPUs, 10 each
# CRISP: the furniture is then learnt from the photos (cloud/splat-test), which takes longer than anyone wants to wait: the
# room is shown before, and the app swaps the crisp furniture in once stage2.json says it is there. Off for one call: crisp=False
CRISP = False
CRISP_SETTINGS = {"iters": 20000, "cap": 600000, "every": True, "judge": False}      # (about 300,000 splats in the phone's file)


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

    # Tests run under another name (SCANSPACE_APP_NAME), never touching the live worker
    APP_NAME = os.environ.get("SCANSPACE_APP_NAME", "scanspace-da3")
    app = modal.App(APP_NAME)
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
        .add_local_file(str(REPO_ROOT / "apps" / "ecommerce" / "src" / "features" / "scanspace" / "core" / "scanObjects.js"), "/opt/scanspace/core/scanObjects.js")
        .add_local_file(str(REPO_ROOT / "apps" / "ecommerce" / "src" / "features" / "scanspace" / "core" / "scanMeshBinary.js"), "/opt/scanspace/core/scanMeshBinary.js")
        .add_local_file(str(REPO_ROOT / "cloud" / "modal-da3" / "scan_pieces_cli.mjs"), "/opt/scanspace/scan_pieces_cli.mjs")
        .add_local_file(str(REPO_ROOT / "cloud" / "modal-da3" / "holefill.py"), "/opt/scanspace/holefill.py")
        .add_local_file(str(REPO_ROOT / "cloud" / "modal-da3" / "harmonize_depths.py"), "/opt/scanspace/harmonize_depths.py")
        .add_local_file(str(REPO_ROOT / "cloud" / "modal-da3" / "crisp.py"), "/opt/scanspace/crisp.py")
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
        .add_local_file(str(REPO_ROOT / "apps" / "ecommerce" / "src" / "features" / "scanspace" / "core" / "scanObjects.js"), "/opt/scanspace/core/scanObjects.js")
        .add_local_file(str(REPO_ROOT / "apps" / "ecommerce" / "src" / "features" / "scanspace" / "core" / "scanMeshBinary.js"), "/opt/scanspace/core/scanMeshBinary.js")
        .add_local_file(str(REPO_ROOT / "cloud" / "modal-da3" / "scan_pieces_cli.mjs"), "/opt/scanspace/scan_pieces_cli.mjs")
        .add_local_file(str(REPO_ROOT / "cloud" / "modal-da3" / "holefill.py"), "/opt/scanspace/holefill.py")
        .add_local_file(str(REPO_ROOT / "cloud" / "modal-da3" / "piece_outlines.py"), "/opt/scanspace/piece_outlines.py")
    )


    # One DA3 container of the parallel depth step. Takes a group of runs (photos + poses), returns for every photo it
    # touched the confidence-weighted depth sum and the confidence sum on the photo's depth grid (zlib float16), which
    # the main container adds up exactly as the single-GPU path did.
    # Second stage (after the room is shown): seam leveling, simplified pieces, hole patches. CPU only, its own small image.
    stage2_image = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("curl", "ca-certificates")
        .run_commands("curl -fsSL https://deb.nodesource.com/setup_20.x | bash - && apt-get install -y nodejs && rm -rf /var/lib/apt/lists/*")
        .pip_install("numpy", "scipy", "pillow", "scikit-image", "requests", "opencv-python-headless", "onnxruntime==1.31.0",
                     "tokenizers==0.23.3", "huggingface_hub")   # (as tested; later tokenizers dropped Tokenizer.encode)
        # Grounding DINO tiny (int8 ONNX, ~200 MB) for the furniture recognition, in the image
        .run_commands("python -c \"from huggingface_hub import hf_hub_download as d; r='onnx-community/grounding-dino-tiny-ONNX'; "
                      "[d(r, f, local_dir='/opt/dino') for f in ('onnx/model_int8.onnx', 'tokenizer.json')]\" "
                      "&& mv /opt/dino/onnx/model_int8.onnx /opt/dino/model_int8.onnx")
        .env({"DINO_DIR": "/opt/dino"})
        .run_commands("mkdir -p /opt/scanspace/apps/ecommerce/src && echo '{\"type\":\"module\"}' > /opt/scanspace/apps/ecommerce/src/package.json"
                      " && mkdir -p /opt/scanspace/cloud/splat-test && echo '{\"type\":\"module\"}' > /opt/scanspace/cloud/splat-test/package.json")
        .add_local_file(str(REPO_ROOT / "apps" / "ecommerce" / "src" / "features" / "scanspace" / "core" / "scanObjects.js"), "/opt/scanspace/apps/ecommerce/src/features/scanspace/core/scanObjects.js")
        .add_local_file(str(REPO_ROOT / "apps" / "ecommerce" / "src" / "features" / "scanspace" / "core" / "scanMeshBinary.js"), "/opt/scanspace/apps/ecommerce/src/features/scanspace/core/scanMeshBinary.js")
        .add_local_file(str(REPO_ROOT / "apps" / "ecommerce" / "src" / "features" / "scanspace" / "core" / "pieceLayout.js"), "/opt/scanspace/apps/ecommerce/src/features/scanspace/core/pieceLayout.js")
        .add_local_file(str(REPO_ROOT / "apps" / "ecommerce" / "src" / "features" / "scanspace" / "core" / "wallPaint.js"), "/opt/scanspace/apps/ecommerce/src/features/scanspace/core/wallPaint.js")
        .add_local_file(str(REPO_ROOT / "cloud" / "splat-test" / "dump_pieces.mjs"), "/opt/scanspace/cloud/splat-test/dump_pieces.mjs")
        .add_local_file(str(REPO_ROOT / "cloud" / "splat-test" / "simplify_pieces.py"), "/opt/scanspace/cloud/splat-test/simplify_pieces.py")
        .add_local_file(str(REPO_ROOT / "cloud" / "holefill" / "seam_level.py"), "/opt/scanspace/cloud/holefill/seam_level.py")
        .add_local_file(str(REPO_ROOT / "cloud" / "holefill" / "patch_holes.py"), "/opt/scanspace/cloud/holefill/patch_holes.py")
        .add_local_file(str(REPO_ROOT / "cloud" / "holefill" / "piece_parts.py"), "/opt/scanspace/cloud/holefill/piece_parts.py")
        .add_local_file(str(REPO_ROOT / "cloud" / "holefill" / "level_patches.py"), "/opt/scanspace/cloud/holefill/level_patches.py")
        .add_local_file(str(REPO_ROOT / "cloud" / "holefill" / "flat_surfaces.py"), "/opt/scanspace/cloud/holefill/flat_surfaces.py")
        .add_local_file(str(REPO_ROOT / "cloud" / "holefill" / "stage2.py"), "/opt/scanspace/cloud/holefill/stage2.py")
        .add_local_dir(str(REPO_ROOT / "cloud" / "recognize"), "/opt/scanspace/cloud/recognize", ignore=["__pycache__"])
    )

    # What the photos show on the walls (UperNet ConvNeXt-small, MIT licence, in the image), CPU: see wall_parts.py
    parts_image = (
        modal.Image.debian_slim(python_version="3.11")
        .pip_install("torch==2.5.1", "torchvision==0.20.1", index_url="https://download.pytorch.org/whl/cpu")
        .pip_install("transformers==4.47.1", "pillow", "numpy")
        .run_commands("python -c \"from transformers import AutoImageProcessor as A, UperNetForSemanticSegmentation as U; "
                      "[m.from_pretrained('openmmlab/upernet-convnext-small') for m in (A, U)]\"")
        .env({"HF_HUB_OFFLINE": "1"})
        .add_local_file(str(REPO_ROOT / "cloud" / "recognize" / "wall_parts.py"), "/opt/scanspace/cloud/recognize/wall_parts.py")
    )

    # (the at most 60 photos of a room are shared over these, 6 each: ~30 s, beside the furniture recognition)
    @app.function(image=parts_image, cpu=4.0, memory=4096, timeout=240, scaledown_window=20, max_containers=12)
    def wall_parts(jpegs):
        sys.path.insert(0, "/opt/scanspace/cloud/recognize")
        import wall_parts as looker

        return looker.parts(jpegs)

    # What looks like wall to those labels but is a door, a cabinet, shelves or a pipe (Qwen3.5-9B, Apache-2.0 licence, in the
    # image): see wall_look.py. (transformers 5.8.0: later ones need `kernels`, which needs the network)
    look_image = (
        modal.Image.debian_slim(python_version="3.11")
        .pip_install("torch==2.8.0", "torchvision==0.23.0", index_url="https://download.pytorch.org/whl/cu126")
        .pip_install("transformers==5.8.0", "accelerate", "pillow", "numpy", "huggingface_hub")
        .run_commands("python -c \"from huggingface_hub import snapshot_download as d; d('Qwen/Qwen3.5-9B', ignore_patterns=['*.gguf'])\"")
        .env({"HF_HUB_OFFLINE": "1"})
        .add_local_file(str(REPO_ROOT / "cloud" / "recognize" / "wall_look.py"), "/opt/scanspace/cloud/recognize/wall_look.py")
    )

    # (48 GB: a long wall with its photos is more than 24 GB holds. One at a time: the account has 10 GPUs in all.
    # No questions: only loads the model, ahead of the first one)
    @app.function(image=look_image, gpu="L40S", memory=16384, timeout=300, scaledown_window=30, max_containers=1)
    def wall_look(questions):
        sys.path.insert(0, "/opt/scanspace/cloud/recognize")
        import wall_look as looker

        return looker.answer(questions)

    # The AI fill (LaMa) of the walls, ceiling and the floors with little real floor to copy: patch_holes.py (second
    # stage) sends each surface as an image + mask and keeps the filled pixels only where it patched. ~25 s on an L4.
    lama_image = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("libgl1", "libglib2.0-0")
        .pip_install("torch==2.4.1", "torchvision==0.19.1", "simple-lama-inpainting==0.1.2", "pillow", "numpy<2", "opencv-python-headless")
        .run_commands("python -c \"from simple_lama_inpainting import SimpleLama; SimpleLama()\"")  # weights in the image
    )

    _lama = {}      # the model, kept while the container lives

    # (each surface asks on its own, as soon as it is ready; no items: only loads the model, ahead of the first one)
    @app.function(image=lama_image, gpu="L4", timeout=300, scaledown_window=30, max_containers=4)
    def lama_fill(items):
        import io as _io
        import torch
        from PIL import Image as _Image, ImageFilter
        from simple_lama_inpainting import SimpleLama

        t0 = time.time()
        lama = _lama.get("model")
        if lama is None:
            lama = _lama["model"] = SimpleLama(device=torch.device("cuda"))
        t1 = time.time()
        out = {}
        for name, img_b, mask_b in items:
            img = _Image.open(_io.BytesIO(img_b)).convert("RGB")
            mask = _Image.open(_io.BytesIO(mask_b)).convert("L").filter(ImageFilter.MaxFilter(7))
            res = lama(img, mask).crop((0, 0, img.width, img.height))
            b = _io.BytesIO(); res.save(b, "PNG"); out[name] = b.getvalue()
        return out, {"loadSec": round(t1 - t0, 2), "fillSec": round(time.time() - t1, 2)}

    # Crisp furniture: the training (gsplat's ready-made build is for Python 3.10, Ubuntu's own; Modal itself needs 3.11,
    # so it runs beside it) ...
    GS = "/opt/gs/bin"
    crisp_image = (
        modal.Image.from_registry("nvidia/cuda:12.1.1-devel-ubuntu22.04", add_python="3.11")
        .apt_install("python3.10-venv", "ninja-build", "build-essential")
        .run_commands("/usr/bin/python3.10 -m venv /opt/gs", f"{GS}/pip install torch==2.4.0 'numpy<2' pillow scipy ninja",
                      f"{GS}/pip install gsplat==1.4.0+pt24cu121 --extra-index-url https://docs.gsplat.studio/whl/pt24cu121")
        .pip_install("numpy", "pillow")      # (this file's own)
        .add_local_file(str(REPO_ROOT / "cloud" / "splat-test" / "train_furniture.py"), "/root/train_furniture.py")
        .add_local_file(str(REPO_ROOT / "cloud" / "splat-test" / "pack_splats.py"), "/root/pack_splats.py")
    )

    # (one at a time: a new scan takes up to 9 of the 10 GPUs the account may use at once, and must not wait for this)
    @app.function(image=crisp_image, gpu="A100-40GB", cpu=4.0, memory=24576, timeout=2700, max_containers=1)
    def crisp_train(inputs: bytes, settings: dict, everything: bool = False) -> dict:
        """inputs: crisp.py's pack_inputs. Returns the splats as pack_splats.py writes them (and with everything, for tests,
        what train_furniture.py gave)."""
        import pickle
        import zipfile
        from io import BytesIO

        d = Path(tempfile.mkdtemp())
        zipfile.ZipFile(BytesIO(inputs)).extractall(d)
        subprocess.run([f"{GS}/python", "/root/train_furniture.py", str(d), str(d / "out.pkl"), json.dumps(settings)], check=True)
        got = pickle.loads((d / "out.pkl").read_bytes())
        (d / "splats.npz").write_bytes(got["npz"])
        t0 = time.time()
        subprocess.run([f"{GS}/python", "/root/pack_splats.py", str(d / "splats.npz"), str(d / "room.splats"), str(d)], check=True)
        got["report"]["packSec"] = round(time.time() - t0, 1)
        return {"splats": (d / "room.splats").read_bytes(), "views": (d / "views.json").read_bytes(), "report": got["report"],
                **({"npz": got["npz"], "pics": got["pics"]} if everything else {})}

    # ... and the small file the phone draws, with the pieces cut and judged by the app's own code
    APP_SRC = "apps/ecommerce/src/features/scanspace"
    crisp_file_image = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("curl", "ca-certificates")
        .run_commands("curl -fsSL https://deb.nodesource.com/setup_20.x | bash - && apt-get install -y nodejs && rm -rf /var/lib/apt/lists/*")
        .pip_install("requests", "numpy", "pillow")
        .run_commands(f"mkdir -p /opt/scanspace/{APP_SRC}/core /opt/scanspace/{APP_SRC}/components /opt/scanspace/cloud/splat-test"
                      " && cd /opt/scanspace && echo '{\"type\":\"module\"}' > package.json && npm install --no-fund --no-audit three@0.187.0")
    )
    for _f in ("core/scanMeshBinary.js", "core/scanObjects.js", "core/scanFloor.js", "core/pieceLayout.js", "components/scanSplats.js"):
        crisp_file_image = crisp_file_image.add_local_file(str(REPO_ROOT / APP_SRC / _f), f"/opt/scanspace/{APP_SRC}/{_f}")
    crisp_file_image = crisp_file_image.add_local_file(str(REPO_ROOT / "cloud" / "splat-test" / "phone_splats.mjs"), "/opt/scanspace/cloud/splat-test/phone_splats.mjs")

    @app.function(image=crisp_file_image, cpu=1.0, memory=4096, timeout=3600)
    def crisp_job(scan_id: str, inputs: bytes, stage2_call: str, supabase_url: str, supabase_key: str, out_folder: str = ""):
        """Learns the furniture beside the second stage, and when both are done adds {out}/stage2/crisp.bin to its result:
        stage2.json then names it in "files", with "crispAt" and "crisp": "done" (or "none": no piece is good enough, or
        "failed"; the app stops waiting for it)."""
        import requests
        import zipfile
        from io import BytesIO

        headers = {"apikey": supabase_key, "Authorization": f"Bearer {supabase_key}"}
        at = f"{supabase_url.rstrip('/')}/storage/v1/object/scan-captures/{(out_folder or scan_id).strip('/')}/stage2"
        t0 = time.time()
        room, said, report = None, "failed", {}

        def put(name, data, ctype):
            up = requests.post(f"{at}/{name}", headers={**headers, "Content-Type": ctype, "x-upsert": "true"}, data=data, timeout=120)
            if not up.ok:
                raise RuntimeError(f"upload {name} ({up.status_code})")

        try:
            learning = crisp_train.spawn(inputs, CRISP_SETTINGS)
            room = modal.FunctionCall.from_id(stage2_call).get(timeout=1200)
            if not room.get("ok"):
                learning.cancel(terminate_containers=True)
                return {"ok": False, "error": "no second stage"}
            learnt = learning.get()
            report = {k: learnt["report"].get(k) for k in ("seconds", "splats", "photos", "furniture", "packSec")}
            d = Path(tempfile.mkdtemp())
            zipfile.ZipFile(BytesIO(room.pop("scan"))).extractall(d)
            (d / "splats").mkdir()
            (d / "splats" / "room.splats").write_bytes(learnt["splats"])
            (d / "splats" / "views.json").write_bytes(learnt["views"])
            p = subprocess.run(["node", "/opt/scanspace/cloud/splat-test/phone_splats.mjs", str(d)], capture_output=True, text=True, timeout=600)
            print(p.stdout[-1500:], p.stderr[-1500:], flush=True)
            if p.returncode != 0:
                raise RuntimeError(p.stderr[-300:])
            report["pieces"] = json.loads(p.stdout.strip().splitlines()[-1])
            said = "done" if report["pieces"]["crisp"] else "none"
        except Exception as exc:  # noqa: BLE001 - the solid furniture stays
            report["error"] = str(exc)[-400:]
            print("crisp:", report["error"], flush=True)
        if not room:
            return {"ok": False, **report}
        # (another run of this scan may have put its own result there meanwhile: its pieces are others)
        now = requests.get(f"{at}/stage2.json", headers={**headers, "Cache-Control": "no-cache"}, params={"t": int(time.time())}, timeout=60).json()
        if now.get("madeAt") != room["madeAt"]:
            return {"ok": False, "error": "the room was made again", **report}
        if said == "done":
            put("crisp.bin", (d / "splats" / "crisp.bin").read_bytes(), "application/octet-stream")
            now["files"] = [f for f in now["files"] if f != "crisp.bin"] + ["crisp.bin"]
            now["crispAt"] = int(time.time())
        now["crisp"] = said
        now["crispReport"] = {**report, "total": round(time.time() - t0, 1)}
        put("stage2.json", json.dumps(now).encode("utf-8"), "application/json")
        return {"ok": said != "failed", "crisp": said, **now["crispReport"]}

    # (the worker's own name, so the second stage reaches lama_fill of the same deploy, test or live)
    @app.function(image=stage2_image, cpu=float(STAGE2_CORES), memory=12288, timeout=900,
                  secrets=[modal.Secret.from_dict({"SCANSPACE_APP_NAME": APP_NAME})])
    def stage2_job(scan_id: str, bundle_path: str, supabase_url: str, supabase_key: str, manifest: dict,
                   out_folder: str = "", seam: bool = False, labels_path: str = "", outlines_call: str = "",
                   progress_id: str = "", recognize: bool = RECOGNIZE, gpu_app: str = "", crisp: bool = False):
        # seam leveling off by default: it recoloured 2-4% of what is on screen with nothing moved (the scan is kept as
        # scanned); seam=True still runs it
        """Everything after the room mesh: {out}/stage2/ gets mesh_sl.bin (colours evened where photos meet, with seam=True),
        patches.glb, rebuilt/<piece id>.glb + rebuilt/pieces.json, and last stage2.json (what the app waits for)."""
        import requests

        headers = {"apikey": supabase_key, "Authorization": f"Bearer {supabase_key}"}
        base = f"{supabase_url.rstrip('/')}/storage/v1/object/scan-captures"
        out_folder = (out_folder or scan_id).strip("/")
        work = Path(tempfile.mkdtemp(prefix=f"s2_{scan_id[:8]}_"))
        t0 = time.time()
        # (the phone waits for this stage too: it shows how far it is, and hears at once if it fails)
        progress = ProgressReporter(supabase_url.rstrip("/"), headers, out_folder, progress_id) if progress_id else None
        tell = progress.report if progress else (lambda *a, **k: None)
        try:
            tell("outlines")
            wanted = [("raw_scan.scraw", bundle_path, True), ("raw_geo.scraw", f"{scan_id}/raw_geo.scraw", False),
                      ("mesh_da3.bin", f"{out_folder}/mesh_da3.bin", True)]
            if labels_path and not outlines_call:
                wanted.append(("photo_labels.json", labels_path, False))
            def fetch(w):
                name, path, needed = w
                r = requests.get(f"{base}/{path}", headers=headers, timeout=120)
                if r.status_code == 200:
                    (work / name).write_bytes(r.content)
                elif needed:
                    raise RuntimeError(f"download {path} ({r.status_code})")
            from concurrent.futures import ThreadPoolExecutor
            with ThreadPoolExecutor(4) as pool:
                list(pool.map(fetch, wanted))
            (work / "manifest_da3.json").write_text(json.dumps(manifest))
            t_dl = time.time() - t0
            if outlines_call:
                # the photo outlines, made meanwhile; without them the pieces are cut by shape alone, like the app does
                try:
                    if modal.FunctionCall.from_id(outlines_call).get(timeout=240).get("ok"):
                        fetch(("photo_labels.json", labels_path, False))
                except Exception as exc:  # noqa: BLE001
                    print("no photo outlines:", str(exc)[-300:], flush=True)
            t_wait = time.time() - t0 - t_dl
            try:
                lama_fill.spawn([])
            except Exception:  # noqa: BLE001 - only a head start
                pass
            if recognize:
                # the box finders and the outline GPUs load their models while the mesh is read and the views drawn (~45 s)
                try:
                    for _ in range(RECOGNIZE_BOX_CONTAINERS):
                        dino_boxes.spawn([], [], 0.0)
                    outl = modal.Function.from_name(gpu_app, "outline_photos") if gpu_app else outline_photos
                    for _ in range(RECOGNIZE_OUTLINE_GPUS):
                        outl.spawn(None)
                except Exception as exc:  # noqa: BLE001 - only a head start
                    print("warm-up:", str(exc)[-200:], flush=True)
            tell("fill")
            try:
                dino_fn = dino_boxes.object_id if recognize else ""   # (by id: a `modal run` test app has no name)
            except Exception:  # noqa: BLE001 - boxes found in this container
                dino_fn = ""
            try:
                parts_fn = wall_parts.object_id
            except Exception:  # noqa: BLE001 - the app then finds the wall's things by shape and colour alone
                parts_fn = ""
            try:
                look_fn = wall_look.object_id
                wall_look.spawn([])      # (a head start)
            except Exception:  # noqa: BLE001 - the list is then made of the photos' labels alone
                look_fn = ""
            proc = subprocess.run([sys.executable, "/opt/scanspace/cloud/holefill/stage2.py", str(work), "/opt/scanspace/cloud"]
                                  + (["--seam"] if seam else []) + (["--recognize"] if recognize else [])
                                  + (["--openings"] if parts_fn else []), capture_output=True,
                                  text=True, timeout=880,
                                  env={**os.environ, "LAMA_APP": gpu_app or APP_NAME, "OUTLINE_APP": gpu_app or APP_NAME,
                                       "PATCH_CORES": str(STAGE2_CORES),
                                       "DINO_THREADS": str(STAGE2_CORES), "DINO_FN": dino_fn, "PARTS_FN": parts_fn, "LOOK_FN": look_fn, "OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "1"})
            print(proc.stdout[-3000:], proc.stderr[-2000:], flush=True)
            report = json.loads((work / "stage2.json").read_text())
            scan = work / "scan"
            uploads = []
            if seam and report["steps"].get("seam_level", {}).get("ok"):
                uploads.append(("mesh_sl.bin", scan / "mesh.bin", "application/octet-stream"))
            if (scan / "holefill" / "patches.glb").exists():
                uploads.append(("patches.glb", scan / "holefill" / "patches.glb", "model/gltf-binary"))
                if report["steps"].get("flat_surfaces", {}).get("ok"):     # (the ceiling and walls as clean flat pictures)
                    uploads.append(("flat.glb", scan / "holefill" / "flat.glb", "model/gltf-binary"))
            # the piece list the app takes (with recognize): the solid models stand in place
            if recognize and report["steps"].get("fit_check", {}).get("ok") and (work / "regroup.json").exists():
                uploads.append(("regroup.json", work / "regroup.json", "application/json"))
            rebuilt = []
            if (scan / "rebuilt" / "pieces.json").exists():
                for e in json.loads((scan / "rebuilt" / "pieces.json").read_text()):
                    uploads.append((f"rebuilt/{e['file']}", scan / "rebuilt" / e["file"], "model/gltf-binary"))
                    rebuilt.append(e)
            t_up = time.time()
            def send(u):
                name, pth, ctype = u
                up = requests.post(f"{base}/{out_folder}/stage2/{name}", headers={**headers, "Content-Type": ctype, "x-upsert": "true"},
                                   data=pth.read_bytes(), timeout=120)
                if not up.ok:
                    raise RuntimeError(f"upload {name} ({up.status_code})")
            with ThreadPoolExecutor(6) as pool:
                list(pool.map(send, uploads))
            # madeAt + triangleCount: the app takes a newer result for a room it already has, if it is for the same mesh
            done = {"madeAt": int(time.time()), "triangleCount": manifest.get("triangleCount"),
                    "cut": report.get("cut"),
                    # doors, windows, curtains, cabinets, shelves, pipes and pictures in the walls: a painted wall leaves them as they are
                    **({"openings": json.loads((work / "openings.json").read_text())} if report["steps"].get("openings", {}).get("ok") else {}),
                    "files": [n for n, _, _ in uploads], "pieces": rebuilt, "steps": report["steps"],
                    **({"crisp": "pending"} if crisp else {}),      # (crisp_job adds it later, and says so here)
                    "sec": {"download": round(t_dl, 1), "outlinesWait": round(t_wait, 1), "work": report.get("sec"), "upload": round(time.time() - t_up, 1),
                            "total": round(time.time() - t0, 1)}}
            requests.post(f"{base}/{out_folder}/stage2/stage2.json", headers={**headers, "Content-Type": "application/json", "x-upsert": "true"},
                          data=json.dumps(done).encode("utf-8"), timeout=60)
            if not crisp:
                return {"ok": True, **done}
            import io as _io
            import zipfile
            packed = _io.BytesIO()
            with zipfile.ZipFile(packed, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as z:
                for name, pth in (("mesh.bin", scan / "mesh.bin"), ("room-preview.json", scan / "room-preview.json"), ("header.json", scan / "header.json"),
                                  ("rebuilt/photo_labels.json", work / "photo_labels.json"),
                                  ("rebuilt/regroup.json", work / "regroup.json" if "regroup.json" in done["files"] else None)):
                    if pth and pth.exists():
                        z.write(pth, name)
            return {"ok": True, **done, "scan": packed.getvalue()}
        except Exception as exc:  # noqa: BLE001 - the app opens the room with its plain look
            tell("stage2_failed")
            return {"ok": False, "error": str(exc)[-500:], "sec": round(time.time() - t0, 1)}
        finally:
            if progress:
                progress.close()
            shutil.rmtree(work, ignore_errors=True)

    # Furniture boxes (Grounding DINO int8, CPU) for a few of recognize.py's wide views: the views are shared over several
    # of these at once, so the second stage waits ~20 s for them instead of ~2.5 min. Same model as tested, same answers.
    @app.function(image=stage2_image, cpu=8.0, memory=4096, timeout=300, scaledown_window=90, max_containers=12)
    def dino_boxes(items, words, threshold):
        sys.path.insert(0, "/opt/scanspace/cloud/recognize")
        import dino
        from io import BytesIO
        from PIL import Image as _Image

        if not items:   # (only loads the model, ahead of the views)
            dino.sess()
            time.sleep(2)   # (so the warm-up calls land on different containers)
            return {}

        out = {}
        for k, b in items:
            r, _ = dino.ask(_Image.open(BytesIO(b)), words, threshold)
            out[k] = [(a, round(float(s), 3), [float(x) for x in np.asarray(bx).round(4)]) for a, s, bx in r]
        return out

    @app.cls(
        image=image,
        gpu="L4",
        volumes={"/models/hf-cache": hf_volume},
        timeout=600,
        scaledown_window=20,  # idle GPUs bill: the runners stop soon after a scan
        max_containers=DA3_RUNNERS * 2,
    )
    class DA3Runner:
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
            t0 = time.time()
            self.model = DepthAnything3.from_pretrained(DEFAULT_MODEL_ID).to("cuda").eval()
            self.load_s = time.time() - t0

        @modal.method()
        def warm(self) -> float:
            """Nothing but the model load: called when a scan starts, so the runners are ready when its photos arrive."""
            return self.load_s

        @modal.method()
        def run_group(self, group: dict) -> dict:
            import zlib

            torch = self.torch
            t0 = time.time()
            work = tempfile.mkdtemp(prefix="da3r_")
            try:
                paths = {}
                for idx, data in group["images"].items():
                    pth = os.path.join(work, f"{int(idx):04d}.jpg")
                    with open(pth, "wb") as f:
                        f.write(data)
                    paths[int(idx)] = pth
                ext = {int(k): np.asarray(v, dtype=np.float32) for k, v in group["extrinsics"].items()}
                intr = {int(k): np.asarray(v, dtype=np.float32) for k, v in group["intrinsics"].items()}
                rot = {int(k): bool(v) for k, v in group["rotated"].items()}
                grid = {int(k): tuple(v) for k, v in group["grid"].items()}
                dsum, wsum = {}, {}
                skipped = 0
                for s_, e_ in group["spans"]:
                    ids = list(range(s_, e_))
                    pred = None
                    for res in (group["res"], 756, 504):
                        try:
                            with torch.inference_mode(), torch.amp.autocast("cuda", dtype=torch.bfloat16):
                                pred = self.model.inference(
                                    image=[paths[i] for i in ids],
                                    extrinsics=np.stack([ext[i] for i in ids]),
                                    intrinsics=np.stack([intr[i] for i in ids]),
                                    process_res=res,
                                    process_res_method="upper_bound_resize",
                                    export_dir=None,
                                )
                            break
                        except torch.OutOfMemoryError:
                            torch.cuda.empty_cache()
                        except Exception as exc:  # one bad run never fails the scan
                            print(f"[da3] run {s_}-{e_} skipped: {type(exc).__name__}: {exc}", flush=True)
                            torch.cuda.empty_cache()
                            break
                    if pred is None:
                        skipped += 1
                        continue
                    d_chunk = pred.depth
                    c_chunk = pred.conf if getattr(pred, "conf", None) is not None else np.ones_like(d_chunk)
                    for k_local, idx in enumerate(ids):
                        tw, th = grid[idx]
                        d = to_grid(d_chunk[k_local], rot[idx], tw, th)
                        c = np.clip(to_grid(c_chunk[k_local], rot[idx], tw, th), 1e-3, 1e4)
                        if idx in dsum:
                            dsum[idx] += d * c
                            wsum[idx] += c
                        else:
                            dsum[idx], wsum[idx] = d * c, c
                    del pred
                    torch.cuda.empty_cache()
                # depth (weighted mean) and weight: float16 is plenty for both, zlib for the wire
                out = {}
                for idx in dsum:
                    w = wsum[idx]
                    out[idx] = (zlib.compress((dsum[idx] / np.maximum(w, 1e-6)).astype("<f2").tobytes(), 1),
                                zlib.compress(np.minimum(w, 6e4).astype("<f2").tobytes(), 1), list(dsum[idx].shape))
                return {"frames": out, "skipped": skipped, "runs": len(group["spans"]), "sec": time.time() - t0,
                        "load_s": self.load_s}
            finally:
                shutil.rmtree(work, ignore_errors=True)

    def parallel_depths(parsed: dict, grid_scale: int, on_chunk=None, runners: int = DA3_RUNNERS):
        """The depth step across `runners` GPU containers. Same runs, same merge as the one-GPU path."""
        import zlib

        res, chunk_sz, step = DA3_CONFIGS[0]
        n_frames = len(parsed["img_paths"])
        n_kf = parsed.get("n_kf", n_frames)
        spans = da3_spans(n_kf, parsed.get("geo_spans", []), chunk_sz, step)
        groups = []
        for part in split_even(spans, runners):
            ids = sorted({i for s_, e_ in part for i in range(s_, e_)})
            groups.append({
                "spans": part, "res": res,
                "images": {i: Path(parsed["img_paths"][i]).read_bytes() for i in ids},
                "extrinsics": {i: parsed["extrinsics"][i].tolist() for i in ids},
                "intrinsics": {i: parsed["intrinsics"][i].tolist() for i in ids},
                "rotated": {i: bool(parsed["rotated_flags"][i]) for i in ids},
                "grid": {i: [n * grid_scale for n in parsed["grid_dims"][i]] for i in ids},
            })
        if on_chunk:
            on_chunk(0, len(spans), 0)
        depth_sum = [None] * n_frames
        w_sum = [None] * n_frames
        done_runs, skipped, stats = 0, 0, []
        for r in DA3Runner().run_group.map(groups, order_outputs=False):
            done_runs += r["runs"]
            skipped += r["skipped"]
            stats.append((round(r["sec"], 1), round(r["load_s"], 1)))
            for idx, (dz, wz, shape) in r["frames"].items():
                idx = int(idx)
                d = np.frombuffer(zlib.decompress(dz), "<f2").astype(np.float32).reshape(shape)
                w = np.frombuffer(zlib.decompress(wz), "<f2").astype(np.float32).reshape(shape)
                if depth_sum[idx] is None:
                    depth_sum[idx], w_sum[idx] = d * w, w.copy()
                else:
                    depth_sum[idx] += d * w
                    w_sum[idx] += w
            if on_chunk:
                on_chunk(done_runs, len(spans), 0)
        print(f"[da3] {len(groups)} runners (run s, load s): {stats}; {skipped} of {len(spans)} runs skipped", flush=True)
        if all(depth_sum[i] is None for i in range(n_kf)):
            raise RuntimeError("Depth Anything 3 gave no depth for any keyframe")
        flat_parts, offsets, dims_out, cursor = [], [], [], 0
        for i in range(n_frames):
            if depth_sum[i] is None:
                w_, h_ = (n * grid_scale for n in parsed["grid_dims"][i])
                depth_sum[i] = np.zeros((h_, w_), dtype=np.float32)
                w_sum[i] = np.ones((h_, w_), dtype=np.float32)
            merged = (depth_sum[i] / np.maximum(w_sum[i], 1e-6)).astype(np.float32).reshape(-1)
            offsets.append(cursor)
            dims_out.append([n * grid_scale for n in parsed["grid_dims"][i]])
            flat_parts.append(merged)
            cursor += merged.size
        return np.concatenate(flat_parts), offsets, dims_out, f"{DEFAULT_MODEL_ID}@res{res}_chunk{chunk_sz}_x{len(groups)}"

    # The main worker: downloads the capture, hands the depth step to the DA3Runner GPUs, builds the mesh on CPU and
    # uploads it. No GPU of its own (the mesh step used to keep an idle L4 billing for minutes). Several scans at once.
    @app.cls(
        image=image,
        cpu=4.0,
        memory=8192,
        timeout=900,
        scaledown_window=30,
        max_containers=4,
    )
    class DA3Worker:
        @modal.method()
        def warm(self, runners: int = DA3_RUNNERS) -> list:
            """Called when a scan starts (the phone, or at the first upload): loads the model on the runners meanwhile."""
            return list(DA3Runner().warm.map([None] * runners, order_outputs=False)) if runners else []

        @modal.method()
        def process(self, body: dict):
            """Same as the web endpoint, callable from tests (modal run)."""
            return self._enhance(body)

        @modal.fastapi_endpoint(method="POST")
        def enhance_scan(self, body: dict):
            return self._enhance(body)

        @modal.fastapi_endpoint(method="POST")
        def warm_runners(self, body: dict):
            """The phone calls this when the scan is finished, before its upload: the runners load the model while the
            photos go up (about the same time), so depth starts at once. Returns at once."""
            runners = max(0, min(int((body or {}).get("runners") or DA3_RUNNERS), DA3_RUNNERS))
            for _ in range(runners):
                DA3Runner().warm.spawn()
            return {"ok": True, "runners": runners}

        def _enhance(self, body: dict):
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

            # Tests write everything under another folder, so the scan's own files stay as they are
            out_folder = str(body.get("outFolder") or scan_id).strip("/")
            work_dir = tempfile.mkdtemp(prefix=f"da3_{scan_id[:8]}_")
            progress = ProgressReporter(supabase_url, headers, out_folder, str(body.get("progressId") or ""))
            timings = {}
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

                timings["download"] = round(time.time() - t0, 1)
                progress.report("prepare")
                parsed = parse_scr1_for_da3(raw_bytes, work_dir)
                # Shape photos from new phone builds, beside the raw scan. Optional: older scans have none.
                geo = None
                geo_path = None
                geo_bytes = None
                if body.get("geometryPhotos", True) is not False:
                    geo_bytes = fetch_geo_bundle(supabase_url, headers, scan_id)
                    if geo_bytes:
                        geo_path = os.path.join(work_dir, "raw_geo.scraw")
                        with open(geo_path, "wb") as f:
                            f.write(geo_bytes)
                        geo = parse_geometry_photos(geo_bytes, work_dir)
                parsed = combine_photos(parsed, geo)
                t_da3 = time.time()
                # Opt-in for tests: depthScale 4 keeps DA3 depth at 4x the phone grid (384x512) instead of 2x
                grid_scale = 4 if body.get("depthScale") == 4 else DEPTH_GRID_SCALE
                depths_flat, offsets, dims_out, used_model = parallel_depths(
                    parsed, grid_scale, on_chunk=lambda done, total, attempt: progress.report("depth", done, total, attempt),
                    runners=int(body.get("runners") or DA3_RUNNERS),
                )
                da3_ms = int((time.time() - t_da3) * 1000)
                timings["prepare"] = round(t_da3 - t0 - timings["download"], 1)
                timings["depth"] = round(da3_ms / 1000, 1)
                t_mesh = time.time()

                depth_fix = body.get("depthFix", DEPTH_FIX) is True
                if depth_fix:
                    t_h = time.time()
                    try:
                        sys.path.insert(0, "/opt/scanspace")
                        import harmonize_depths
                        depths_flat = harmonize_depths.harmonize(raw_bytes, geo_bytes if geo else None, depths_flat, offsets, dims_out,
                                                                 geo["indices"] if geo else [])
                    except Exception as exc:  # noqa: BLE001 - the depths as they were
                        print("harmonize failed:", str(exc)[-300:], flush=True)
                        depth_fix = False
                    timings["harmonize"] = round(time.time() - t_h, 1)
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
                want_stage2 = STAGE2 and body.get("stage2", True) is not False
                want_outlines = PIECE_OUTLINES and body.get("pieceOutlines", True) is not False
                if want_outlines:
                    import threading

                    def warm_outlines():
                        try:
                            piece_outlines_job.spawn("", "", "", "", {})
                            for _ in range(OUTLINE_GPUS - 1):
                                outline_photos.spawn(None)
                        except Exception:  # noqa: BLE001 - only a head start
                            pass
                    timer = threading.Timer(OUTLINES_WARM_SEC, warm_outlines)
                    timer.daemon = True
                    timer.start()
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
                    env={**os.environ, "SCANSPACE_FINE_FACTOR": "4" if body.get("fineFactor") == 4 else "2",
                         **({"SCANSPACE_DA3_ALIGN": "0", "SCANSPACE_GEO_TEXTURE_WEIGHT": "1"} if depth_fix else {})},
                )
                if proc.returncode != 0:
                    return {
                        "ok": False,
                        "error": f"TSDF reconstruction failed: {proc.stderr[-600:] or proc.stdout[-600:]}",
                    }

                # the mesh step's phases (from the node tool), for timing
                try:
                    timings["meshPhases"] = json.loads(proc.stdout.strip().splitlines()[-1]).get("phases")
                except Exception:  # noqa: BLE001
                    pass
                if body.get("keepMeshInputs"):
                    # tests only: the mesh step's inputs, so it can be timed and changed on a laptop
                    for name, pth in [("depths.bin", depths_bin_path), ("meta.json", meta_path)] + (
                            [("geo_rgb.bin", geo["rgb_path"])] if geo else []):
                        try:
                            with open(pth, "rb") as f:
                                requests.post(f"{supabase_url}/storage/v1/object/scan-captures/{out_folder}/meshinputs/{name}",
                                              headers={**headers, "Content-Type": "application/octet-stream", "x-upsert": "true"},
                                              data=f.read(), timeout=120)
                        except Exception:  # noqa: BLE001
                            pass
                with open(out_mesh_path, "rb") as f:
                    mesh_bytes = f.read()
                with open(out_manifest_path, "r", encoding="utf-8") as f:
                    manifest = json.load(f)

                timings["mesh"] = round(time.time() - t_mesh, 1)
                t_save = time.time()
                mesh_obj_path = f"{out_folder}/mesh_da3.bin"
                manifest_obj_path = f"{out_folder}/manifest_da3.json"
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
                    up_depths = requests.post(
                        f"{supabase_url}/storage/v1/object/scan-captures/{depth_obj_path}",
                        headers={**headers, "Content-Type": "application/gzip", "x-upsert": "true"},
                        data=gzip.compress(depths_flat.astype("<f2").tobytes(), compresslevel=6),
                        timeout=90,
                    )
                    if not up_depths.ok:
                        return {"ok": False, "error": f"Failed to upload {depth_obj_path} ({up_depths.status_code})"}
                    with open(meta_path, "rb") as f:
                        up_meta = requests.post(
                            f"{supabase_url}/storage/v1/object/scan-captures/{scan_id}/da3_depths_meta.json",
                            headers={**headers, "Content-Type": "application/json", "x-upsert": "true"},
                            data=f.read(),
                            timeout=30,
                        )
                    if not up_meta.ok:
                        return {"ok": False, "error": f"Failed to upload da3_depths_meta.json ({up_meta.status_code})"}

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
                outlines_call = ""
                labels_path = f"{out_folder}/photo_labels.json"
                # (results made before this moment are an earlier run's: the app waits for newer ones)
                since = int(time.time())
                if want_outlines:
                    try:
                        outlines_call = piece_outlines_job.spawn(scan_id, bundle_path, supabase_url, supabase_key,
                                                                 json.loads(json.dumps(manifest)), out_folder).object_id
                        # The app looks for this file until it appears
                        manifest["photoLabels"] = {"path": labels_path, "pending": True, "since": since}
                    except Exception as exc:  # noqa: BLE001 - reported, the mesh is still good
                        manifest["photoLabelsError"] = str(exc)[-400:]

                # The second stage starts at once: it fetches its files while the outlines are made, then waits for them
                if want_stage2:
                    want_crisp = body.get("crisp", CRISP) is True
                    try:
                        second = stage2_job.spawn(scan_id, bundle_path, supabase_url, supabase_key, json.loads(json.dumps(manifest)), out_folder,
                                         labels_path=labels_path if outlines_call else "", outlines_call=outlines_call,
                                         progress_id=progress.progress_id, recognize=body.get("recognize", RECOGNIZE) is True, crisp=want_crisp)
                        # The app looks for {folder}/stage2.json until it appears (it is uploaded last)
                        manifest["stage2"] = {"folder": f"{out_folder}/stage2", "pending": True, "since": since}
                    except Exception as exc:  # noqa: BLE001 - reported, the mesh is still good
                        manifest["stage2Error"] = str(exc)[-400:]
                        want_crisp = False
                    if want_crisp:
                        t_c = time.time()
                        try:
                            sys.path.insert(0, "/opt/scanspace")
                            import crisp
                            crisp_job.spawn(scan_id, crisp.pack_inputs(raw_bytes, geo_bytes if geo else None, depths_flat, offsets, dims_out,
                                                                       geo["indices"] if geo else [], manifest),
                                            second.object_id, supabase_url, supabase_key, out_folder)
                        except Exception as exc:  # noqa: BLE001 - reported, the solid furniture is still good
                            manifest["crispError"] = str(exc)[-400:]
                        timings["crisp"] = round(time.time() - t_c, 1)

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
                    "timings": {**timings, "save": round(time.time() - t_save, 1)},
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
    @app.function(image=outlines_image, gpu="L4", cpu=2.0, memory=8192, timeout=300, scaledown_window=45, max_containers=8)
    def outline_photos(share):
        """Part of the photos outlined on a GPU of its own (None: only loads the model, ahead of the call)."""
        sys.path.insert(0, "/opt/scanspace")
        import piece_outlines
        from io import BytesIO
        from PIL import Image as _Image

        piece_outlines.sam_model()
        if share is None:
            return None
        jpegs, prompts = share
        return piece_outlines.pack(piece_outlines.segment(prompts, lambda k: np.asarray(_Image.open(BytesIO(jpegs[k])).convert("RGB"))))

    @app.function(image=outlines_image, gpu="L4", cpu=4.0, memory=8192, timeout=600, scaledown_window=45)
    def piece_outlines_job(scan_id: str, bundle_path: str, supabase_url: str, supabase_key: str, manifest: dict,
                           out_folder: str = ""):
        """Uploads {folder}/photo_labels.json: which pieces the photos show as separate things (piece_outlines.py).
        Without a scan it only loads the model, ahead of the call that needs it."""
        import requests

        sys.path.insert(0, "/opt/scanspace")
        from functools import partial
        import piece_outlines

        if not scan_id:
            piece_outlines.sam_model()
            return {"ok": True, "warm": True}
        out_folder = (out_folder or scan_id).strip("/")
        headers = {"apikey": supabase_key, "Authorization": f"Bearer {supabase_key}"}
        base = f"{supabase_url.rstrip('/')}/storage/v1/object/scan-captures"
        work_dir = tempfile.mkdtemp(prefix=f"outl_{scan_id[:8]}_")
        t0 = time.time()
        try:
            got = {}
            for key, path in (("raw", bundle_path), ("mesh", f"{out_folder}/mesh_da3.bin")):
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
                                                 pieces, polygon, ceiling, others=OUTLINE_GPUS - 1,
                                                 send=lambda share: partial(outline_photos.spawn(share).get, timeout=120))
            labels["stats"] = {**stats, "ms": int((time.time() - t0) * 1000)}
            labels["madeAt"] = int(time.time())
            up = requests.post(f"{base}/{out_folder}/photo_labels.json",
                               headers={**headers, "Content-Type": "application/json", "x-upsert": "true"},
                               data=json.dumps(labels, separators=(",", ":")).encode("utf-8"), timeout=60)
            if not up.ok:
                raise RuntimeError(f"upload photo_labels.json ({up.status_code})")
            return {"ok": True, **labels["stats"]}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": str(exc)[-400:]}
        finally:
            shutil.rmtree(work_dir, ignore_errors=True)


if modal is not None:
    @app.local_entrypoint()
    def speedtest(scan_id: str, runners: int = DA3_RUNNERS, warm: bool = False, keep_inputs: bool = False,
                  save_depths: bool = False, depth_fix: bool = False, folder: str = "speedtest"):
        """Times the whole cloud step on an uploaded scan; writes only under {scan_id}/{folder}/ (and with
        save_depths, {scan_id}/da3_depths.f16.gz and da3_depths_meta.json). depth_fix: the depth fix for this run."""
        t0 = time.time()
        w = DA3Worker()
        if warm:
            # as the phone does at Finish: the runners load while the photos upload (taken as 25 s here)
            for _ in range(runners):
                DA3Runner().warm.spawn()
            time.sleep(25)
            t0 = time.time()
        r = w.process.remote({"scanId": scan_id, "outFolder": f"{scan_id}/{folder}", "runners": runners,
                              "pieceOutlines": False, "filledSurfaces": False, "stage2": False,
                              "keepMeshInputs": keep_inputs, "saveDepths": save_depths, "depthFix": depth_fix})
        r.pop("manifest", None)
        print(json.dumps({**r, "wallSec": round(time.time() - t0, 1)}, indent=1))


if modal is not None:
    @app.local_entrypoint()
    def stage2test(scan_id: str, folder: str = "speedtest", recognize: bool = False, gpu_app: str = "scanspace-da3"):
        """Times the second stage on the {folder} mesh (from speedtest); writes only under {scan_id}/{folder}/stage2/.
        recognize: the furniture recognition for this run. gpu_app: the deployed app whose lama_fill and outline_photos
        it calls (a `modal run` app cannot be looked up by name; those two functions only answer, they keep nothing)."""
        import urllib.request

        req = urllib.request.Request(f"{DEFAULT_SUPABASE_URL}/storage/v1/object/scan-captures/{scan_id}/{folder}/manifest_da3.json",
                                     headers={"apikey": DEFAULT_SUPABASE_KEY, "Authorization": f"Bearer {DEFAULT_SUPABASE_KEY}"})
        man = json.loads(urllib.request.urlopen(req, timeout=60).read())
        t0 = time.time()
        r = stage2_job.remote(scan_id, f"{scan_id}/raw_scan.scraw", DEFAULT_SUPABASE_URL, DEFAULT_SUPABASE_KEY, man,
                              out_folder=f"{scan_id}/{folder}", seam=True, labels_path=f"{scan_id}/photo_labels.json", recognize=recognize,
                              gpu_app=gpu_app)
        print(json.dumps({**r, "wallSec": round(time.time() - t0, 1)}, indent=1))


if modal is not None:
    @app.local_entrypoint()
    def crispdepths(scan: str, out: str):
        """What the crisp furniture is learnt from, for a scan of this laptop (a .scan-debug folder with raw_scan.scraw,
        raw_geo.scraw and room-preview.json): only the depth step runs in the cloud, nothing is uploaded."""
        sys.path.insert(0, str(Path(__file__).parent))
        import crisp
        import harmonize_depths

        d = Path(scan)
        raw = (d / "raw_scan.scraw").read_bytes()
        geo_bytes = (d / "raw_geo.scraw").read_bytes() if (d / "raw_geo.scraw").exists() else None
        work_dir = tempfile.mkdtemp()
        parsed = parse_scr1_for_da3(raw, work_dir)
        geo = parse_geometry_photos(geo_bytes, work_dir) if geo_bytes else None
        flat, offsets, dims, used = parallel_depths(combine_photos(parsed, geo), DEPTH_GRID_SCALE)
        picked = geo["indices"] if geo else []
        flat = harmonize_depths.harmonize(raw, geo_bytes if geo else None, flat, offsets, dims, picked)
        man = json.loads((d / "room-preview.json").read_text(encoding="utf-8"))["metadata"]["scanMesh"]
        Path(out).write_bytes(crisp.pack_inputs(raw, geo_bytes if geo else None, flat, offsets, dims, picked, man))
        print(out, used, len(dims), "photos", round(Path(out).stat().st_size / 1e6, 1), "MB")

    @app.local_entrypoint()
    def crisptest(inputs: str, out: str, settings: str = "{}"):
        """Learns the crisp furniture from crispdepths' file, with these settings (JSON, see train_furniture.py)."""
        t0 = time.time()
        r = crisp_train.remote(Path(inputs).read_bytes(), {**CRISP_SETTINGS, "every": False, "judge": True, **json.loads(settings)}, True)
        d = Path(out)
        (d / "pics").mkdir(parents=True, exist_ok=True)
        for name, data in (("room.splats", r["splats"]), ("views.json", r["views"]), ("splats.npz", r["npz"]), ("report.json", json.dumps(r["report"]).encode())):
            (d / name).write_bytes(data)
        for name, data in r["pics"].items():
            (d / "pics" / name).write_bytes(data)
        print({k: v for k, v in r["report"].items() if k not in ("log", "test")}, "wallSec", round(time.time() - t0))
