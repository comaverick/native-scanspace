"""One-off test: fill the holes of flattened room surfaces with LaMa on a Modal L4. Run with `modal run`."""
import io, json, os, time, pathlib
import modal

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("libgl1", "libglib2.0-0")
    .pip_install("torch==2.4.1", "torchvision==0.19.1", "simple-lama-inpainting==0.1.2", "pillow", "numpy<2")
    .pip_install("opencv-python-headless")
    .run_commands("python -c \"from simple_lama_inpainting import SimpleLama; SimpleLama()\"")
)
app = modal.App("scanspace-lama-test", image=image)


@app.function(gpu="L4", timeout=600)
def fill(items):
    import numpy as np, torch
    from PIL import Image, ImageFilter
    from simple_lama_inpainting import SimpleLama
    import importlib.metadata as md
    t0 = time.time()
    lama = SimpleLama(device=torch.device("cuda"))
    t1 = time.time()
    out = {}
    for name, img_b, mask_b in items:
        img = Image.open(io.BytesIO(img_b)).convert("RGB")
        mask = Image.open(io.BytesIO(mask_b)).convert("L").filter(ImageFilter.MaxFilter(7))
        res = lama(img, mask)
        res = res.crop((0, 0, img.width, img.height))
        b = io.BytesIO(); res.save(b, "PNG"); out[name] = b.getvalue()
    meta = {"loadSec": round(t1 - t0, 2), "fillSec": round(time.time() - t1, 2),
            "license": md.metadata("simple-lama-inpainting").get("License")}
    return out, meta


@app.local_entrypoint()
def main(folder: str):
    d = pathlib.Path(folder)
    planes = json.loads((d / "planes.json").read_text())
    items = [(p["name"], (d / f"{p['name']}.png").read_bytes(), (d / f"{p['name']}_hole.png").read_bytes()) for p in planes]
    t = time.time()
    out, meta = fill.remote(items)
    for name, b in out.items():
        (d / f"{name}_filled.png").write_bytes(b)
    meta["callSec"] = round(time.time() - t, 2)
    (d / "lama_meta.json").write_text(json.dumps(meta))
    print(json.dumps(meta))
