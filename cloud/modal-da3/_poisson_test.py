"""Temporary test: the mesh step with smooth piece rebuild, from saved DA3 depth (CPU only). Not part of the worker."""
import json
from pathlib import Path

import modal

_R = Path(__file__).resolve()
ROOT = _R.parents[2] if len(_R.parents) > 2 else _R.parent
app = modal.App("scanspace-poisson-test")
image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("curl", "ca-certificates", "libgl1", "libgomp1", "libegl1", "libglib2.0-0", "libx11-6", "libusb-1.0-0")
    .run_commands("curl -fsSL https://deb.nodesource.com/setup_20.x | bash - && apt-get install -y nodejs && rm -rf /var/lib/apt/lists/*")
    .pip_install("open3d", "numpy", "pillow", "requests")
    .run_commands("mkdir -p /opt/scanspace/core && echo '{\"type\":\"module\"}' > /opt/scanspace/core/package.json")
    .add_local_file(str(ROOT / "scripts" / "pull-scan.mjs"), "/opt/scanspace/scripts/pull-scan.mjs")
    .add_local_file(str(ROOT / "scripts" / "reconstruct-scan.mjs"), "/opt/scanspace/scripts/reconstruct-scan.mjs")
    .add_local_file(str(ROOT / "cloud" / "modal-da3" / "reconstruct_da3_cli.mjs"), "/opt/scanspace/reconstruct_da3_cli.mjs")
    .add_local_file(str(ROOT / "cloud" / "modal-da3" / "piece_poisson.py"), "/opt/scanspace/piece_poisson.py")
    .add_local_file(str(ROOT / "src" / "features" / "scanspace" / "core" / "scanObjects.js"), "/opt/scanspace/core/scanObjects.js")
    .add_local_file(str(ROOT / "src" / "features" / "scanspace" / "core" / "scanMeshBinary.js"), "/opt/scanspace/core/scanMeshBinary.js")
)
URL = "https://mvyikzmpppigubpthipn.supabase.co"
KEY = "sb_publishable_RSPxWy-wgaC8XfRjxJAYPg_FxTB1WJU"


@app.function(image=image, cpu=8.0, memory=16384, timeout=1200)
def run(scan_id: str, env: dict):
    import gzip, io, os, struct, subprocess, tempfile
    import numpy as np, requests
    from PIL import Image
    h = {"apikey": KEY, "Authorization": f"Bearer {KEY}"}
    d = tempfile.mkdtemp()
    get = lambda n: requests.get(f"{URL}/storage/v1/object/scan-captures/{scan_id}/{n}", headers=h, timeout=120).content
    open(f"{d}/raw.scraw", "wb").write(get("raw_scan.scraw"))
    geo = get("raw_geo.scraw"); open(f"{d}/geo.scraw", "wb").write(geo)
    np.frombuffer(gzip.decompress(get("da3_depths.f16.gz")), dtype="<f2").astype("<f4").tofile(f"{d}/depths.f32")
    meta = json.loads(get("da3_depths_meta.json"))
    _, _, hl = struct.unpack("<III", geo[:12]); G = json.loads(geo[12:12 + hl]); base = 12 + hl
    out = bytearray(); offs = []
    for gi in meta["geoIndices"]:
        k = G["keyframes"][gi]; cols, rows = (96, 128) if k["orientation"] in (6, 8) else (128, 96)
        im = Image.open(io.BytesIO(geo[base + k["jpegOffset"]:base + k["jpegOffset"] + k["jpegLength"]])).convert("RGB").resize((cols, rows), Image.BILINEAR)
        offs.append(len(out)); out += np.asarray(im, dtype=np.uint8).tobytes()
    open(f"{d}/geo_rgb.u8", "wb").write(out); meta["geoRgbOffsets"] = offs
    json.dump(meta, open(f"{d}/meta.json", "w"))
    p = subprocess.run(["node", "--max-old-space-size=12000", "/opt/scanspace/reconstruct_da3_cli.mjs", "--raw", f"{d}/raw.scraw", "--depths-bin", f"{d}/depths.f32",
                        "--meta", f"{d}/meta.json", "--geo-raw", f"{d}/geo.scraw", "--geo-rgb", f"{d}/geo_rgb.u8", "--out-mesh", f"{d}/mesh.bin",
                        "--out-manifest", f"{d}/manifest.json", "--scripts-dir", "/opt/scanspace/scripts", "--core-dir", "/opt/scanspace/core"],
                       capture_output=True, text=True, env={**os.environ, **env}, timeout=1100)
    ok = p.returncode == 0
    return {"ok": ok, "log": (p.stderr[-3000:] + p.stdout[-1500:]), "mesh": open(f"{d}/mesh.bin", "rb").read() if ok else b"",
            "manifest": open(f"{d}/manifest.json").read() if ok else ""}


@app.local_entrypoint()
def main(out: str, poisson: int = 1):
    env = {"SCANSPACE_GEO_TEXTURE_WEIGHT": "0.3"}
    if poisson:
        env["SCANSPACE_POISSON_CMD"] = "python /opt/scanspace/piece_poisson.py"
    r = run.remote("a6bfdee1-fc22-49c2-ac6e-c8eca9641582", env)
    print("LOG", r["log"])
    if r["ok"]:
        os.makedirs(out, exist_ok=True)
        open(f"{out}/mesh.bin", "wb").write(r["mesh"]); open(f"{out}/manifest.json", "w").write(r["manifest"])
        print("SAVED", out)


import os  # noqa: E402
